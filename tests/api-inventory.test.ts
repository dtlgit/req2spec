import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type BusinessAnalysis, type Observation, readDemoFiles, sha256 } from "../packages/analysis-core/src/index.js";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { analyzeDemoSnapshot, ingestDemo } from "../packages/demo-parser/src/index.js";
import { apiInventorySchema, buildContract, buildCoverage, coverageSchema, renderContractMd } from "../packages/contract-builder/src/index.js";
import { contractSchema } from "../packages/contract-schema/src/index.js";
import { runWorkflow } from "../packages/workflow-core/src/index.js";
import { renderDiffMd } from "../packages/diff-engine/src/index.js";
import { scenarios } from "../fixtures/stage-4/cases.mjs";
import { diffContracts } from "../packages/diff-engine/src/index.js";

const directories: string[] = [];
async function temporary() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "inventory-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("inventory-")) {
      throw new Error("Unsafe test cleanup");
    }
    await rm(directory, { recursive: true, force: true });
  }
});
async function demo(text = "<template><main>账户</main></template>") {
  return analyzeDemoSnapshot({ files: new Map([["App.vue", text]]), hash: sha256(text) });
}
const prose = "# 账户\n## 功能要求\n用户可冻结账户。请求 account_id：string，必填。响应 success：boolean，必返。";
async function supplement() {
  const prd = parsePrd(prose), source = await demo();
  const evidence = prd.sections.find(section => section.text.includes("用户可冻结"))!.evidence;
  const field = (name: string, direction: Observation["direction"], type: Observation["type"]): Observation => ({
    scope: "prose", path: [name], direction, type, required: true, nullable: false, enum: [], desc: name,
    role: direction === "request" ? "submit" : "display", source: "prd", evidence, confidence: 1, usage: [],
  });
  const businessAnalysis: BusinessAnalysis = {
    prdHash: prd.hash, demoHash: source.hash, requirements: [{ id: "freeze", name: "冻结账户", operation: "action",
      disposition: "api", reason: "原文明确业务动作和请求响应字段", evidence: [evidence], targets: [],
      fields: [field("account_id", "request", "string"), field("success", "response", "boolean")] }],
  };
  return { prd, demo: source, businessAnalysis, project: "inventory" };
}

describe("required API inventory and source reconciliation", () => {
  it("preserves PRD-only CRUD and fields without manufacturing Demo usage or published paths", async () => {
    const prd = parsePrd(`## 新增账户
### 请求参数
| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| account_id | string | 是 | 账户 ID |
### 响应参数
| 参数 | 类型 | 必返 | 说明 |
|---|---|---|---|
| success | boolean | 是 | 结果 |
## 删除账户`);
    const source = await demo(), contract = buildContract({ project: "账户", prd, demo: source });
    expect(contractSchema.safeParse(contract).success).toBe(true);
    expect(contract.endpoints.map(endpoint => endpoint.name).sort()).toEqual(["删除账户", "新增账户"]);
    expect(contract.endpoints.every(endpoint => !endpoint.usage.length && endpoint.extensions?.["x-prd-only"])).toBe(true);
    const create = contract.endpoints.find(endpoint => endpoint.name === "新增账户")!;
    expect(create.request.fields[0]).toMatchObject({ name: "account_id", usedAt: [], source: "prd" });
    expect(create.response.fields[0]).toMatchObject({ name: "success", required: true, usedAt: [] });
    const results = buildCoverage({ contract, prd, demo: source });
    expect(apiInventorySchema.safeParse(results.apiInventory).success).toBe(true);
    expect(coverageSchema.safeParse(results.coverage).success).toBe(true);
    expect(results.apiInventory.every(item => item.requirementStatus === "prd-only" && !item.path)).toBe(true);
    expect(results.coverage.items.filter(item => item.kind === "field").every(item => item.endpointIds.length)).toBe(true);
    expect(results.coverage.summary.conclusion).toBe("needs-review");
    const markdown = renderContractMd({ contract, ...results });
    expect(markdown).toContain("## 接口需求总览");
    expect(markdown).toContain("PRD 要求，Demo 未实现");
    expect(markdown).not.toContain("/__proposal/");
    expect(markdown).not.toContain("sha256:");
  });
  it("closes attributed items for review without upgrading their evidence grade", async () => {
    const value = await supplement();
    const contract = buildContract(value);
    const { coverage } = buildCoverage({ ...value, contract });
    const section = coverage.items.find(item => item.kind === "section" && item.endpointIds.length)!;
    expect(section.status).toBe("attributed");
    expect(coverage.items.filter(item => item.kind === "field").every(item => item.status === "attributed")).toBe(true);
    expect(coverage.summary.attributed).toBeGreaterThan(0);
  });
  it("keeps an explicit PRD endpoint and identifies unknown-direction fields as pending", async () => {
    const prd = parsePrd(`## POST /accounts
| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| account_id | string | 是 | 账户 |
| 无法归一的参数 | string | 是 | 未知 |
### 响应参数
| 参数 | 类型 | 必返 | 说明 |
|---|---|---|---|
| success | boolean | 必返 | 结果 |`);
    const source = await demo(), contract = buildContract({ project: "账户", prd, demo: source });
    const { apiInventory, coverage } = buildCoverage({ contract, prd, demo: source });
    expect(apiInventory[0]).toMatchObject({ method: "POST", path: "/accounts", requirementStatus: "prd-only" });
    expect(contract.endpoints[0]!.request.fields).toEqual([]);
    expect(coverage.items.find(item => item.name.endsWith(".account_id"))).toMatchObject({ status: "pending", endpointIds: [] });
    expect(coverage.sourceIssues.some(item => item.includes("无法归一的参数"))).toBe(true);
    expect(contract.endpoints[0]!.response.fields[0]?.required).toBe(true);
  });
  it("inventories button-only interactions, preserving identical-line identities and multiline source evidence", async () => {
    const source = await demo(`<template><button @click="freeze">冻结账户</button><button @click="exportAccounts">导出账户</button>
<button @click="archive">
归档账户
</button></template>`);
    expect(new Set(source.interactions!.map(item => item.id)).size).toBe(3);
    const prd = parsePrd("# 账户"), contract = buildContract({ project: "账户", prd, demo: source });
    const { coverage, apiInventory } = buildCoverage({ contract, prd, demo: source });
    expect(apiInventory.filter(item => item.requirementStatus === "pending")).toHaveLength(3);
    expect(coverage.items.filter(item => item.kind === "interaction" && item.status === "pending")).toHaveLength(3);
    expect(renderContractMd({ contract })).toContain("冻结账户");
    const action = source.interactions!.find(item => item.handler === "archive")!;
    const supplemented = buildContract({ project: "账户", prd, demo: source, businessAnalysis: {
      prdHash: prd.hash, demoHash: source.hash, requirements: [{ id: "archive", name: "归档账户", operation: "action",
        disposition: "api", reason: "Demo 动作候选", evidence: [action.evidence], targets: [action.id], fields: [] }],
    } });
    expect(supplemented.endpoints.find(endpoint => endpoint.name === "归档账户")?.usage[0]?.component).toBe("App.vue");
    expect(buildCoverage({ contract: supplemented, prd, demo: source }).apiInventory.filter(item => item.requirementStatus === "pending")).toHaveLength(2);
  });
  it("only excludes statically visible local boolean UI assignments and keeps calls or compound handlers pending", async () => {
    const source = await demo(`<script setup>
import { ref } from "vue";
const visible = ref(true);
function closeDialog() { visible.value = false; }
function closePanel() { fetch("/close"); }
</script><template>
<button @click="closeDialog">关闭</button>
<button @click="closePanel">关闭面板</button>
<button @click="closeDialog(); freeze()">冻结</button>
</template>`);
    expect(source.interactions!.map(item => item.disposition)).toEqual(["frontend-only", "pending", "pending"]);
    const prd = parsePrd("# 账户"), contract = buildContract({ project: "账户", prd, demo: source });
    const { coverage } = buildCoverage({ contract, prd, demo: source });
    expect(coverage.items.filter(item => item.kind === "interaction").map(item => item.status)).toEqual(["frontend-only", "covered", "pending"]);
  });
  it("keeps standalone explicit requests in the inventory with source locations, not inferred page access", async () => {
    const source = await analyzeDemoSnapshot({ files: new Map([["api.ts", 'fetch("/accounts");']]), hash: sha256("api-only") });
    const prd = parsePrd("# 账户"), contract = buildContract({ project: "账户", prd, demo: source });
    expect(buildCoverage({ contract, prd, demo: source }).apiInventory.some(item => item.path === "/accounts")).toBe(true);
    expect(contract.endpoints[0]?.openQuestions.some(item => item.includes("尚未关联到受支持页面"))).toBe(true);
  });
  it("reports unsupported/broken files and ignored assets without corrupting generated-directory cache identity", async () => {
    const directory = await temporary();
    await writeFile(path.join(directory, "App.tsx"), "export const App = () => <button>Export</button>;");
    await writeFile(path.join(directory, "bad.ts"), "const broken = ;");
    await writeFile(path.join(directory, "diagram.png"), "not parsed");
    const first = await readDemoFiles(directory);
    await mkdir(path.join(directory, ".req2spec"));
    await writeFile(path.join(directory, ".req2spec", "internal.json"), "{}");
    const next = await readDemoFiles(directory);
    expect(next.hash).toBe(first.hash);
    expect(next.inventory).toEqual(first.inventory);
    const source = await ingestDemo({ path: directory });
    expect(source.inventory).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: "App.tsx", status: "unsupported" }),
      expect.objectContaining({ file: "bad.ts", status: "unsupported" }),
      expect.objectContaining({ file: "diagram.png", status: "ignored" }),
    ]));
  });
  it("detects a field dropped by normalized-name collision against emitted fields, not just input counts", async () => {
    const source = await demo(`<script setup>const record = { accountId: "A", account_id: "B" };</script>
<template><p>{{ record.accountId }}{{ record.account_id }}</p></template>`);
    const prd = parsePrd("# 账户"), contract = buildContract({ project: "账户", prd, demo: source });
    const { coverage } = buildCoverage({ contract, prd, demo: source });
    expect(coverage.items.filter(item => item.kind === "field" && item.status === "pending")).toHaveLength(1);
    expect(coverage.sourceIssues.some(item => item.includes("命名归一冲突"))).toBe(true);
  });
  it("rejects coverage built from stale source hashes", async () => {
    const input = await supplement(), contract = buildContract(input);
    expect(() => buildCoverage({ contract, prd: parsePrd("# Different"), demo: input.demo })).toThrow("current PRD and Demo");
  });
});

describe("evidence-bound semantic supplements", () => {
  it("models prose-only requirements and marks supplemental facts unconfirmed", async () => {
    const input = await supplement(), contract = buildContract(input);
    const { apiInventory, coverage } = buildCoverage({ contract, prd: input.prd, demo: input.demo });
    expect(apiInventory[0]?.name).toBe("冻结账户");
    expect(contract.endpoints[0]!.request.fields[0]).toMatchObject({ name: "account_id", confidence: 0.65,
      extensions: { "x-business-supplement": true }, usedAt: [] });
    expect(coverage.items.find(item => item.id === "business:freeze")?.status).toBe("candidate");
    expect(renderContractMd({ contract })).toContain("均由需求依据推导，非源码观测");
    expect(input.businessAnalysis.requirements[0]!.fields[0]!.confidence).toBe(1);
  });
  it.each(["stale", "quote", "line", "field", "substring", "target", "ambiguous", "usage", "duplicate", "no-operation"] as const)(
    "rejects %s supplemental input instead of silently inventing facts", async kind => {
      const input = await supplement(), analysis = input.businessAnalysis, requirement = analysis.requirements[0]!;
      if (kind === "stale") analysis.prdHash = sha256("old");
      if (kind === "quote") requirement.evidence = [{ type: "prd", file: "prd.md", loc: "L3", quote: "不存在的字段" }];
      if (kind === "line") requirement.evidence = [{ type: "prd", file: "prd.md", loc: "L2", quote: "用户可冻结账户" }];
      if (kind === "field") requirement.fields[0]!.path = ["invented_id"];
      if (kind === "substring") requirement.fields[0]!.path = ["id"];
      if (kind === "target") requirement.targets = ["unknown"];
      if (kind === "ambiguous") requirement.targets = ["first", "second"];
      if (kind === "usage") requirement.fields[0]!.usage = [{ component: "App.vue", screen: "account", loc: "L99", role: "submit" }];
      if (kind === "duplicate") analysis.requirements.push(structuredClone(requirement));
      if (kind === "no-operation") delete requirement.operation;
      expect(() => buildContract(input)).toThrow();
    });
  it("cannot suppress a PRD/API request using frontend-only interpretation", async () => {
    const prd = parsePrd("## POST /freeze"), source = await demo();
    expect(() => buildContract({ project: "账户", prd, demo: source, businessAnalysis: {
      prdHash: prd.hash, demoHash: source.hash, requirements: [{ id: "hide", name: "隐藏", disposition: "frontend-only",
        reason: "不合法抑制", targets: ["POST /freeze"], evidence: [prd.sections[0]!.evidence], fields: [] }],
    } })).toThrow("cannot suppress");
  });
  it("publishes inventory/coverage in current and immutable analysis paths and reuses source stages on semantic changes", async () => {
    const directory = await temporary(), demoDirectory = path.join(directory, "demo");
    await mkdir(demoDirectory);
    await writeFile(path.join(demoDirectory, "App.vue"), "<template><main>账户</main></template>");
    const prd = parsePrd(prose), source = await ingestDemo({ path: demoDirectory }), input = await supplement();
    input.businessAnalysis.prdHash = prd.hash;
    input.businessAnalysis.demoHash = source.hash;
    const pipeline = { project: "账户", feature: "冻结", prd: { text: prose }, demo: { path: demoDirectory },
      businessAnalysis: input.businessAnalysis, outputDirectory: path.join(directory, "output") };
    const first = await runWorkflow({ pipeline }), warm = await runWorkflow({ pipeline });
    expect(warm.result.cache.misses).toEqual([]);
    expect(warm.result.publication?.document1.status).toBe("unchanged");
    expect(warm.runDirectory).toBe(first.runDirectory);
    expect(JSON.parse(await readFile(first.apiInventoryFile, "utf8"))).toEqual(first.result.apiInventory);
    expect(JSON.parse(await readFile(first.coverageFile, "utf8"))).toEqual(first.result.coverage);
    expect(JSON.parse(await readFile(path.join(first.runDirectory, "分析文件/coverage.json"), "utf8"))).toEqual(first.result.coverage);
    expect(first.result.document1).toContain("account_id");
    expect(first.result).not.toHaveProperty("document2");
    expect(JSON.parse(await readFile(first.qualityFile, "utf8"))).toEqual(first.result.quality);
    expect(JSON.parse(await readFile(first.fieldAuditFile, "utf8"))).toEqual(first.result.fieldAudit);
    const changed = structuredClone(input.businessAnalysis);
    changed.requirements[0]!.name = "冻结指定账户";
    const next = await runWorkflow({ pipeline: { ...pipeline, ...first.result.publication!.updateTarget, businessAnalysis: changed } });
    expect(next.result.cache.hits).toEqual(expect.arrayContaining(["prd", "demo"]));
    expect(next.result.cache.misses).toEqual(expect.arrayContaining(["frontend", "document1"]));
    expect(next.document1File).toBe(first.document1File);
    expect(next.result.publication?.document1.status).toBe("updated");
    expect(await readFile(path.join(first.runDirectory, "冻结前端接口需求说明书.md"), "utf8")).toBe(first.result.document1);
  });
  it("omits empty difference sections and baseline metadata while retaining every real difference", async () => {
    const inputs = scenarios().aligned, mappingDirectory = await temporary();
    const aligned = await diffContracts({ frontend: inputs.frontend, backend: inputs.backend, mappingDirectory });
    const markdown = renderDiffMd({ diff: aligned });
    expect(markdown).not.toContain("## 参数差异总览");
    expect(markdown).not.toContain("## 确定差异详情");
    expect(markdown).not.toContain("## 需人工复核");
    expect(markdown).not.toContain("sha256:");
    const { frontend, backend } = scenarios().mixed;
    const mixed = await diffContracts({ frontend, backend, mappingDirectory });
    const report = renderDiffMd({ diff: mixed });
    expect(mixed.differences.every(item => report.includes(`#### ${item.id} `))).toBe(true);
    expect(report).toContain("建议改法（后端）");
    expect(report).toContain("建议改法（前端）");
  });
  it("inventories change/dynamic events and prototype buttons with no handler", async () => {
    const source = await demo(`<template><input type="file" @change="upload"/>
<button>导出账户</button><button @[event]="handle">动态操作</button></template>`);
    expect(source.interactions!.map(item => item.event)).toEqual(["change", "button", "dynamic:event"]);
    const prd = parsePrd("# 账户"), contract = buildContract({ project: "账户", prd, demo: source });
    const inventory = buildCoverage({ contract, prd, demo: source }).apiInventory;
    expect(inventory.filter(item => item.requirementStatus === "pending")).toHaveLength(3);
    expect(new Set(inventory.map(item => item.key)).size).toBe(inventory.length);
  });
  it("makes an unparsed enum/location/example visible in source issues", async () => {
    const prd = parsePrd(`## POST /accounts
### 请求参数
| 参数名称 | 类型 | 必填 | 枚举 | 位置 | 示例 |
|---|---|---|---|---|---|
| status | int | 是 | 开启或关闭 | URL | "incorrect" |`);
    const source = await demo(), contract = buildContract({ project: "账户", prd, demo: source });
    const { coverage } = buildCoverage({ contract, prd, demo: source });
    expect(coverage.sourceIssues.some(item => item.includes("枚举声明未解析"))).toBe(true);
    expect(coverage.sourceIssues.some(item => item.includes("参数位置"))).toBe(true);
    expect(coverage.sourceIssues.some(item => item.includes("示例未解析"))).toBe(true);
    expect(coverage.summary.conclusion).toBe("needs-review");
  });
});
