import { describe, expect, it } from "vitest";
import { sha256, type BusinessAnalysis, type BusinessField } from "../packages/analysis-core/src/index.js";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { analyzeDemoSnapshot } from "../packages/demo-parser/src/index.js";
import { buildContract, buildCoverage, buildFieldAudit, renderContractMd } from "../packages/contract-builder/src/index.js";
import { ingestApiDoc } from "../packages/doc-parser/src/index.js";
import { diffContracts } from "../packages/diff-engine/src/index.js";

async function input() {
  const prd = parsePrd("# 广告报表\n## 功能说明\n查询包含统计日期；结果包含配置表头、指标标识、留存天数、单位、精度、明细与汇总。列键连接表头与数据，排序沿用列键。");
  const files = new Map([
    ["Filters.vue", '<script setup>const filters = { dateRange: "2026-11-01" };</script><template><input v-model="filters.dateRange"></template>'],
    ["Table.vue", '<script setup>const rows = [{ value: 20 }];</script><template><div>{{ rows }}</div></template>'],
    ["Summary.vue", '<script setup>const summary = { value: 20 };</script><template><div>{{ summary.value }}</div></template>'],
  ]);
  const demo = await analyzeDemoSnapshot({ files, hash: sha256(JSON.stringify([...files])) });
  const evidence = prd.sections[2]!.evidence;
  const field = (path: string[], label: string, type: BusinessField["type"],
    direction: BusinessField["direction"] = "response", example?: BusinessField["example"]): BusinessField => ({
    scope: "query", path, type, direction, required: null, nullable: false, enum: [], desc: label,
    role: direction === "request" ? "filter" : "display", source: "prd", evidence, confidence: 0.65, usage: [],
    design: { sourceLabel: label, reason: "业务数据结构建议，待联调确认" },
    ...(example === undefined ? {} : { example }),
  });
  const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, demoHash: demo.hash, requirements: [{
    id: "query", name: "查询广告报表数据", operation: "read", disposition: "api", targets: [],
    reason: "同一报表查询包含筛选、表头、明细和汇总", evidence: [evidence],
    fields: [
      field(["dateRange"], "统计日期", "string", "request"),
      field(["columns"], "配置表头", "array"),
      field(["columns", "$item"], "配置表头", "object"),
      field(["columns", "$item", "columnKey"], "列键", "string"),
      field(["columns", "$item", "fieldId"], "指标标识", "string"),
      field(["columns", "$item", "cohortDay"], "留存天数", "int"),
      field(["columns", "$item", "unit"], "单位", "string"),
      field(["columns", "$item", "precision"], "精度", "int"),
      field(["rows"], "明细", "array"),
      field(["rows", "$item"], "明细", "object"),
      field(["rows", "$item", "value"], "明细", "number"),
      field(["summary"], "汇总", "object"),
      field(["summary", "value"], "汇总", "number"),
      field(["sort", "$item", "columnKey"], "列键", "string", "request"),
    ],
    dataNeeds: [
      { id: "headers", label: "配置表头", direction: "response", evidence,
        fieldPaths: [["columns", "$item", "columnKey"], ["columns", "$item", "fieldId"],
          ["columns", "$item", "cohortDay"], ["columns", "$item", "unit"], ["columns", "$item", "precision"]] },
      { id: "rows", label: "明细", direction: "response", evidence, fieldPaths: [["rows", "$item", "value"]] },
      { id: "summary", label: "汇总", direction: "response", evidence, fieldPaths: [["summary", "value"]] },
      { id: "sort", label: "排序", direction: "request", evidence, fieldPaths: [["sort", "$item", "columnKey"]] },
    ],
  }] };
  return { project: "广告报表", prd, demo, businessAnalysis, generatedAt: "2026-11-10T00:00:00Z" };
}

describe("advertising report field completeness regression", () => {
  it("merges one evidenced semantic query across components and retains supplemental fields and lineage", async () => {
    const source = await input(), contract = buildContract(source);
    expect(contract.endpoints).toHaveLength(1);
    const query = contract.endpoints[0]!;
    expect(query.name).toBe("查询广告报表数据");
    expect(query.response.fields.map(field => field.name)).toEqual(["columns", "rows", "summary"]);
    expect(new Set(query.usage.map(item => item.component))).toEqual(new Set(["Filters.vue", "Table.vue", "Summary.vue"]));
    const coverage = buildCoverage({ contract, prd: source.prd, demo: source.demo }).coverage;
    expect(coverage.items.filter(item => item.id.startsWith("prd-field:")).every(item => item.endpointIds.length === 1)).toBe(true);
    expect(buildFieldAudit(contract).summary).toMatchObject({ dataNeeds: 4, modeled: 4, missing: 0, ambiguous: 0, incomplete: 0 });
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("columns\\[\\].columnKey");
    expect(markdown).not.toContain("关联多个接口");
  });
  it("flags missing columns rather than silently accepting rows and summary as a complete query", async () => {
    const source = await input(), requirement = source.businessAnalysis.requirements[0]!;
    requirement.fields = requirement.fields.filter(field => field.path[0] !== "columns");
    const contract = buildContract(source), audit = buildFieldAudit(contract);
    expect(audit.summary).toMatchObject({ dataNeeds: 4, modeled: 3, missing: 1, conclusion: "needs-review" });
    expect(audit.items.find(item => item.id.endsWith(":headers"))).toMatchObject({
      status: "missing", paths: expect.arrayContaining(["columns[].columnKey"]),
    });
    expect(contract.endpoints[0]!.response.fields.some(field => field.name === "columns")).toBe(false);
    expect(renderContractMd({ contract })).toContain("对应字段未进入最终契约");
  });
  it("does not treat a full header example as a full nested field contract", async () => {
    const source = await input(), requirement = source.businessAnalysis.requirements[0]!;
    requirement.fields = requirement.fields.filter(field => field.path[0] !== "columns" || field.path.length === 1);
    requirement.fields.find(field => field.path[0] === "columns")!.example = [{ columnKey: "cost:7", fieldId: "cost", cohortDay: 7 }];
    requirement.dataNeeds![0]!.fieldPaths = [["columns"]];
    const audit = buildFieldAudit(buildContract(source));
    expect(audit.items.find(item => item.id.endsWith(":headers"))!.status).toBe("incomplete");
    expect(audit.items.find(item => item.kind === "structure" && item.label === "columns")!.reason).toBe("数组项结构未知");
  });
  it("flags legacy API supplements without a data checklist without inventing missing business fields", async () => {
    const source = await input(), requirement = source.businessAnalysis.requirements[0]!;
    delete requirement.dataNeeds;
    requirement.fields = requirement.fields.filter(field => field.path[0] !== "columns");
    const contract = buildContract(source), audit = buildFieldAudit(contract);
    expect(audit.summary).toMatchObject({ dataNeeds: 0, undeclaredRequirements: 1, conclusion: "needs-review" });
    expect(audit.items.find(item => item.kind === "checklist")).toMatchObject({
      requirementId: "query", endpointId: contract.endpoints[0]!.id, status: "missing", paths: [],
    });
    expect(contract.endpoints[0]!.response.fields.some(field => field.name === "columns")).toBe(false);
    expect(renderContractMd({ contract })).toContain("尚未声明逐接口数据需求");
  });
  it("records an undesigned data need and enforces its evidence and unique ID", async () => {
    const source = await input(), requirement = source.businessAnalysis.requirements[0]!;
    requirement.dataNeeds![0]!.fieldPaths = [];
    expect(buildFieldAudit(buildContract(source)).items[0]).toMatchObject({ status: "missing", reason: "尚未提供对应字段设计" });
    requirement.dataNeeds!.push({ ...requirement.dataNeeds![0]! });
    expect(() => buildContract(source)).toThrow("Duplicate UI data need ID");
    requirement.dataNeeds!.pop();
    requirement.dataNeeds![0]!.evidence = { type: "prd", file: "prd.md", loc: "L3", quote: "不存在的表头依据" };
    expect(() => buildContract(source)).toThrow("Business evidence");
  });
  it("reports every rejected requirement in one response", () => {
    const prd = parsePrd("# 广告报表\n## 查询\n用户在报表页查询广告数据。");
    const evidence = { type: "prd" as const, file: "prd.md", loc: "L3", quote: "用户在报表页查询广告数据。" };
    const businessAnalysis = { prdHash: prd.hash, requirements: ["list", "detail"].map(id => ({
      id, name: id, disposition: "api" as const, reason: "报表查询", targets: [], evidence: [evidence],
    })) };
    expect(() => buildContract({ project: "报表", prd, businessAnalysis }))
      .toThrow(/requirement "list"[\s\S]*requirement "detail"/);
  });
  it("accepts verbatim evidence with an omitted file or a wider collected range", () => {
    const prd = parsePrd("# 广告报表\n## 查询\n用户在报表页查询广告数据。\n结果包含总数。");
    const quote = "用户在报表页查询广告数据。";
    const analysis = (evidence: BusinessAnalysis["requirements"][number]["evidence"][number]) => ({
      prdHash: prd.hash, requirements: [{ id: "query", name: "查询", operation: "read" as const,
        disposition: "api" as const, reason: "报表查询", targets: [], evidence: [evidence], fields: [] }],
    });
    expect(() => buildContract({ project: "报表", prd,
      businessAnalysis: analysis({ type: "prd", loc: "L3", quote }) })).not.toThrow();
    expect(() => buildContract({ project: "报表", prd,
      businessAnalysis: analysis({ type: "prd", file: "prd.md", loc: "L1-L4", quote }) })).not.toThrow();
    expect(() => buildContract({ project: "报表", prd,
      businessAnalysis: analysis({ type: "prd", loc: "L3", quote: "并不存在的需求" }) })).toThrow(/Business evidence.*query/);
  });
  it("never merges different explicitly declared query paths under the same semantic need", async () => {
    const source = await input();
    const files = new Map([
      ["One.vue", '<script setup>const rows = [{ value: 1 }]; fetch("/reports/one");</script><template><div>{{ rows }}</div></template>'],
      ["Two.vue", '<script setup>const rows = [{ value: 2 }]; fetch("/reports/two");</script><template><div>{{ rows }}</div></template>'],
    ]);
    source.demo = await analyzeDemoSnapshot({ files, hash: sha256(JSON.stringify([...files])) });
    source.businessAnalysis.demoHash = source.demo.hash;
    const contract = buildContract(source);
    expect(contract.endpoints.filter(endpoint => !endpoint.extensions?.["x-proposed"]).map(endpoint => endpoint.path))
      .toEqual(["/reports/one", "/reports/two"]);
    expect(contract.openQuestions.some(question => question.includes("关联多个接口"))).toBe(true);
  });
  it("compares supplemented column children from the exact same frontend used for document 1", async () => {
    const contract = buildContract(await input()), endpoint = contract.endpoints[0]!;
    const backend = await ingestApiDoc({ project: "广告报表", source: { text: JSON.stringify({
      openapi: "3.0.3", info: { title: "Reports", version: "1" }, paths: {
        [endpoint.path]: { get: { responses: { "200": { description: "结果", content: {
          "application/json": { schema: { type: "object", properties: { columns: { type: "array",
            items: { type: "object", properties: { fieldId: { type: "string" } } } } } } },
        } } } } },
      },
    }) } });
    const diff = await diffContracts({ frontend: contract, backend: backend.contract });
    expect(diff.differences.some(item => item.type === "MISSING_IN_BACKEND" && item.frontend?.path === "columns[].columnKey")).toBe(true);
  });
});
