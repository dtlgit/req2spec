import path from "node:path";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { sha256, type BusinessAnalysis } from "../packages/analysis-core/src/index.js";
import { analyzeDemoSnapshot, ingestDemo } from "../packages/demo-parser/src/index.js";
import { ingestPrd, parsePrd } from "../packages/prd-parser/src/index.js";
import { buildContract, buildCoverage, renderContractMd } from "../packages/contract-builder/src/index.js";
import { toolRegistry } from "../packages/mcp-server/src/tools/registry.js";

const requiredHeadings = ["文档说明", "接口需求总览", "前端交互与接口映射"];
function headings(markdown: string) {
  return [...markdown.matchAll(/^## (.+)$/gm)].map(match => match[1]!);
}
function mapping(markdown: string) {
  return markdown.split("## 前端交互与接口映射\n")[1]!.split("\n## ")[0]!;
}
async function sources(text = "<template><main>账户</main></template>") {
  return analyzeDemoSnapshot({ files: new Map([["App.vue", text]]), hash: sha256(text) });
}

describe("incremental document format compatibility", () => {
  it("keeps the required introduction, inventory and mapping before unchanged CRUD details", async () => {
    const base = path.resolve("fixtures/stage-2/product-crud");
    const prd = await ingestPrd({ path: path.join(base, "prd.md") });
    const demo = await ingestDemo({ path: path.join(base, "demo") });
    const contract = buildContract({ project: "产品管理", prd, demo });
    const markdown = renderContractMd({ contract });
    expect(headings(markdown).slice(0, 3)).toEqual(requiredHeadings);
    expect(headings(markdown)).toEqual(expect.arrayContaining(["新增接口", "删除接口", "修改接口", "查询接口"]));
    expect(markdown).toContain("| 编号 | 操作 | 接口需求 | 请求方式 | 作用 / 触发位置 | 需求状态 |");
    expect(markdown).toContain("| 页面 / 控件 | 交互 / 使用场景 | 接口需求 | 关联状态 | 来源位置 |");
    for (const endpoint of contract.endpoints) {
      expect(mapping(markdown)).toContain(`${endpoint.id} ${endpoint.name}`);
      const detail = markdown.split(`### ${endpoint.id} ${endpoint.name}\n`)[1]!.split(/\n##? /)[0]!;
      const sections = ["**作用**", "**请求方式**", "**接口路径**", "**请求格式**",
        "**业务依据**", "**使用位置**", "**请求参数**",
        ...(endpoint.request.fields.length ? ["**请求示例"] : []), "**响应参数**",
        ...(endpoint.response.fields.length ? ["**响应结构示例**"] : [])];
      const positions = sections.map(section => detail.indexOf(section));
      expect(positions.every(position => position >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(detail).toMatch(/\| 来源 \/ 使用位置 \||全部字段来源：/);
    }
    const examples = [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!));
    expect(examples).toContainEqual({ products: [{ product_id: "P001", product_name: "产品A" }] });
    expect(markdown).not.toContain("sha256:");
    expect(markdown).not.toContain("## 人工审核");
    expect(markdown).not.toContain("## 全局契约约定");
  });

  it("retains pending events, same-line identities and frontend-only effects without manufacturing APIs", async () => {
    const demo = await sources(`<script setup>
import { ref } from "vue";
const visible = ref(true);
function closeDialog() { visible.value = false; }
</script><template><button @click="freeze">冻结账户</button><button @click="exportAccounts">导出账户</button>
<button @click="closeDialog">关闭</button></template>`);
    const prd = parsePrd("# 账户");
    const contract = buildContract({ project: "账户", prd, demo });
    const coverage = buildCoverage({ contract, prd, demo });
    const markdown = renderContractMd({ contract, ...coverage });
    const table = mapping(markdown);
    expect(contract.endpoints).toEqual([]);
    expect(coverage.apiInventory).toHaveLength(2);
    expect(table).toContain("click：freeze");
    expect(table).toContain("click：exportAccounts");
    expect(table).toContain("click：closeDialog");
    expect(table.match(/待确认是否需要接口/g)).toHaveLength(2);
    expect(table).toContain("不需要接口（当前判断） | 纯前端效果，判定待核对");
    expect(table.match(/^\| /gm)).toHaveLength(4);
    expect(table).not.toContain("EP-");
  });

  it("shows evidence-bound candidate event associations once, identically with or without coverage", async () => {
    const demo = await sources('<template><button @click="archive">归档账户</button></template>');
    const prd = parsePrd("# 账户");
    const event = demo.interactions![0]!;
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, demoHash: demo.hash, requirements: [
      { id: "archive", name: "归档账户", operation: "action", disposition: "api",
        reason: "由 Demo 归档按钮识别的候选业务动作", evidence: [event.evidence], targets: [event.id], fields: [] },
    ] };
    const contract = buildContract({ project: "账户", prd, demo, businessAnalysis });
    const coverage = buildCoverage({ contract, prd, demo });
    const plain = renderContractMd({ contract });
    const enriched = renderContractMd({ contract, ...coverage });
    expect(mapping(plain)).toBe(mapping(enriched));
    expect(mapping(plain)).toContain("click：archive");
    expect(mapping(plain)).toContain("候选接口，关联待确认");
    expect(mapping(plain).match(/EP-001 归档账户/g)).toHaveLength(1);
    expect(mapping(plain)).not.toContain("/__proposal/");
    const atomic = await toolRegistry.find(tool => tool.name === "render_contract_md")!.execute({ contract });
    expect(atomic.markdown).toBe(plain);
  });

  it("retains PRD-only requirements in the mapping with no invented Demo control", async () => {
    const demo = await sources();
    const prd = parsePrd("## 新增账户\n## 删除账户");
    const contract = buildContract({ project: "账户", prd, demo });
    const table = mapping(renderContractMd({ contract }));
    for (const endpoint of contract.endpoints) {
      const row = table.split("\n").find(line => line.includes(`${endpoint.id} ${endpoint.name}`))!;
      expect(row).toContain("未关联 Demo 控件");
      expect(row).toContain("PRD 要求，Demo 关联待确认");
      expect(row).toContain("[prd.md:");
      expect(row).not.toContain("[App.vue:");
    }
    expect(table).not.toContain("click");
  });

  it("keeps one mapping row per page and never presents a requirement document as a usage location", () => {
    const image = `[IMAGE sha256:${"a".repeat(64)}`;
    const transcript = [
      `${image} 区域 14,12,120,24]`, "原文：数据范围", "不确定：无", "",
      `${image} 区域 238,52,190,26]`, "原文：☑ 剔除代投渠道", "不确定：无", "",
      `${image} 区域 338,370,126,44]`, "原文：取消　应用", "不确定：无",
    ].join("\n");
    const prd = parsePrd(transcript, "截图转写.md");
    const group = prd.sections.find(section => section.text.includes("数据范围"))!.evidence;
    const checkbox = prd.sections.find(section => section.text.includes("剔除代投渠道"))!.evidence;
    const buttons = prd.sections.find(section => section.text.includes("取消"))!.evidence;
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, requirements: [{
      id: "save", name: "保存统计口径设置", operation: "update", disposition: "api", reason: "应用按钮提交口径设置",
      targets: [prd.sections.find(section => section.text.includes("取消"))!.id], evidence: [buttons],
      frontend: { page: "统计口径设置弹窗", trigger: "点击「应用」按钮", outcome: "口径按所选值保存", preconditions: [], failures: [] },
      fields: [
        { scope: "business:save", path: ["dataRange"], type: "object", required: null, nullable: false, enum: [],
          desc: "数据范围分组", role: "submit", source: "prd", evidence: group, confidence: 0.6, usage: [], direction: "request",
          design: { sourceLabel: "数据范围", reason: "分组标题" } },
        { scope: "business:save", path: ["dataRange", "excludeAgencyChannel"], type: "boolean", required: null, nullable: false, enum: [],
          desc: "是否剔除代投渠道", role: "submit", source: "prd", evidence: checkbox, confidence: 0.6, usage: [], direction: "request",
          design: { sourceLabel: "剔除代投渠道", reason: "复选框文案" } },
      ],
    }] };
    const contract = buildContract({ project: "广告数据报表", prd, businessAnalysis });
    const markdown = renderContractMd({ contract }), table = mapping(markdown);
    expect(contract.endpoints).toHaveLength(1);
    expect(table.match(/EP-001/g)).toHaveLength(1);
    expect(table).not.toContain("使用位置（提交输入）");
    expect(markdown).toContain("未取得实现证据，仅记录需求来源。");
    expect(markdown).not.toContain("[IMAGE");
    expect(markdown).not.toContain("sha256:");
    expect(markdown).not.toContain("未分类原文");
    expect(markdown).toContain("业务概念：剔除代投渠道");
  });

  it("defines an identical request/response shape once and drops a constant source column", () => {
    const text = "# 账户\n## 界面说明\n查询账户时展示 account_id、status 与 level。\n## 交互说明\n保存账户时提交 account_id、status 与 level。";
    const prd = parsePrd(text);
    const query = prd.sections.find(section => section.text.includes("查询账户时展示"))!;
    const save = prd.sections.find(section => section.text.includes("保存账户时提交"))!;
    const fields = (direction: "request" | "response") => ["account_id", "status", "level"].map(name => ({
      scope: "business", path: [name], type: "string" as const, required: true, nullable: false, enum: [],
      desc: name, role: (direction === "request" ? "submit" : "display") as "submit" | "display", source: "prd" as const,
      evidence: direction === "request" ? save.evidence : query.evidence, confidence: 0.6, usage: [], direction,
    }));
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, requirements: [
      { id: "query", name: "查询账户", operation: "read", disposition: "api", reason: "查询并展示账户字段",
        targets: [], evidence: [query.evidence],
        frontend: { page: "账户页", trigger: "进入账户页", outcome: "展示账户字段", preconditions: [], failures: [] },
        dataNeeds: [{ id: "show", label: "账户字段", direction: "response", fieldPaths: [["account_id"]], evidence: query.evidence }],
        fields: fields("response") },
      { id: "save", name: "保存账户", operation: "update", disposition: "api", reason: "保存账户字段",
        targets: [], evidence: [save.evidence],
        frontend: { page: "账户页", trigger: "点击保存按钮", outcome: "账户字段保存成功", preconditions: [], failures: [] },
        dataNeeds: [{ id: "submit", label: "提交账户字段", direction: "request", fieldPaths: [["account_id"]], evidence: save.evidence }],
        fields: fields("request") },
    ] };
    const contract = buildContract({ project: "账户", prd, businessAnalysis });
    const markdown = renderContractMd({ contract });
    expect(contract.endpoints).toHaveLength(2);
    expect(markdown).toMatch(/与 EP-\d{3} 的请求字段同构/);
    expect(markdown.match(/^\| 参数 \| 类型 \| 必填 \| 说明 \| 约束 \/ 状态 \|$/gm)).toHaveLength(1);
    expect(markdown).not.toContain("| 来源 / 使用位置 |");
    expect(markdown).toContain("全部字段来源：");
  });

  it("does not turn standalone request declarations into verified click triggers", async () => {
    const demo = await analyzeDemoSnapshot({ files: new Map([["api.ts", 'fetch("/accounts");']]), hash: sha256("api-only") });
    const contract = buildContract({ project: "账户", prd: parsePrd("# 账户"), demo });
    const table = mapping(renderContractMd({ contract, sourcePaths: { demoRoot: path.resolve("fixtures") } }));
    expect(table).toContain("使用位置");
    expect(table).toContain("已关联源码声明，调用链待核对");
    expect(table).toContain(`${path.resolve("fixtures/api.ts").replaceAll("\\", "/")}:1`);
    expect(table).not.toContain("click");
  });

  it("retains semantic frontend-only and unresolved dispositions in the mapping", async () => {
    const demo = await sources('<template><button @click="changeTab">切换页签</button></template>');
    const prd = parsePrd("# 账户\n## 功能说明\n账户同步的业务边界尚未确定。");
    const event = demo.interactions![0]!;
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, demoHash: demo.hash, requirements: [
      { id: "tabs", name: "切换页签", disposition: "frontend-only", reason: "页签切换为本地展示候选",
        evidence: [event.evidence], targets: [event.id], fields: [] },
      { id: "sync", name: "账户同步", disposition: "pending", reason: "业务边界尚未确定",
        evidence: [prd.sections[2]!.evidence], targets: [], fields: [] },
    ] };
    const contract = buildContract({ project: "账户", prd, demo, businessAnalysis });
    const table = mapping(renderContractMd({ contract }));
    expect(table).toContain("不需要接口（当前判断） | 纯前端效果，判定待核对");
    expect(table).toContain("PENDING-001 账户同步 | 待确认是否需要接口");
    expect(contract.endpoints).toHaveLength(0);
  });

  it("accepts previous contracts without the new optional event extension", async () => {
    const demo = await sources('<template><button @click="exportAccounts">导出账户</button></template>');
    const contract = buildContract({ project: "账户", prd: parsePrd("# 账户"), demo });
    delete contract.extensions!["x-frontend-interactions"];
    const markdown = renderContractMd({ contract });
    expect(headings(markdown).slice(0, 3)).toEqual(requiredHeadings);
    expect(mapping(markdown)).toContain("PENDING-001 导出账户");
    expect(mapping(markdown)).not.toContain("click");
  });

  it("keeps the required sections visible even when no interfaces or interactions are recognized", async () => {
    const contract = buildContract({ project: "账户", prd: parsePrd("# 账户"), demo: await sources() });
    const markdown = renderContractMd({ contract });
    expect(headings(markdown)).toEqual([...requiredHeadings, "需求缺口"]);
    expect(markdown).toContain("尚未识别接口需求");
    expect(mapping(markdown)).toContain("尚未取得可关联的交互或使用位置");
    expect(markdown).not.toContain("## 查询接口");
    expect(markdown).toContain("## 需求缺口");
  });

  it("keeps the single maintained template and MCP format instructions aligned with the renderer", async () => {
    const frontendTemplate = await readFile(path.resolve("templates/frontend-confirmation.v0.1.md"), "utf8");
    expect(headings(frontendTemplate).slice(0, 3)).toEqual(requiredHeadings);
    expect(frontendTemplate).toContain("checks-passed");
    for (const toolName of ["render_contract_md", "run_pipeline"]) {
      const description = toolRegistry.find(tool => tool.name === toolName)!.description;
      requiredHeadings.forEach(heading => expect(description).toContain(heading));
      expect(description).toContain("full");
    }
  });

  it("applies an explicitly declared unified response structure to every endpoint", async () => {
    const prd = parsePrd('## 查询账户\n### 响应参数\n```json\n{"account_id":"A001"}\n```');
    const contract = buildContract({ project: "账户", prd,
      conventions: { namingStyle: "snake_case", envelope: { code: "int", message: "string", data: "object" },
        pagination: {}, auth: "待确认", timeFormat: "待确认" } });
    const endpoint = contract.endpoints[0]!;
    expect(endpoint.response.envelope).toBe(true);
    expect(endpoint.response.fields.map(field => field.name)).toEqual(["code", "message", "data"]);
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("统一结构：响应为 { code, message, data }");
    const examples = [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!));
    expect(examples).toContainEqual({ code: 0, message: "success", data: { account_id: "A001" } });
  });

  it("renders the same structure and content for repeated identical source inputs", async () => {
    const prd = parsePrd("## 查询账户\n### 响应参数\n```json\n{\"rows\":[{\"accountId\":\"A001\"}],\"total\":1}\n```");
    const demo = await sources();
    const input = { project: "账户", prd, demo, generatedAt: "2026-11-10T00:00:00Z" };
    const first = renderContractMd({ contract: buildContract(input) });
    expect(renderContractMd({ contract: buildContract(input) })).toBe(first);
    expect(headings(first).slice(0, 3)).toEqual(requiredHeadings);
    expect([...first.matchAll(/^\| 参数 \| 类型 \| (必填|必返) \| 说明/gm)]).toHaveLength(2);
  });
});
