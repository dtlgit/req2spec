import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sha256, type BusinessField, type BusinessAnalysis } from "../packages/analysis-core/src/index.js";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { analyzeDemoSnapshot } from "../packages/demo-parser/src/index.js";
import { buildContract, buildCoverage, renderContractMd } from "../packages/contract-builder/src/index.js";
import { contractSchema, type Contract, type Field } from "../packages/contract-schema/src/index.js";
import { toolRegistry } from "../packages/mcp-server/src/tools/registry.js";

const conventions: Contract["conventions"] = {
  namingStyle: "preserve", envelope: {}, pagination: {}, auth: "待确认", timeFormat: "待确认",
};
async function demo(text = "<template><main>报表</main></template>") {
  return analyzeDemoSnapshot({ files: new Map([["Report.vue", text]]), hash: sha256(text) });
}
function examples(markdown: string): Record<string, unknown>[] {
  return [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!));
}
function paths(fields: Field[], prefix = ""): string[] {
  return fields.flatMap(field => {
    const at = field.name === "$item" ? `${prefix}[]` : prefix ? `${prefix}.${field.name}` : field.name;
    return [at, ...(field.type === "object" ? paths(field.children, at)
      : field.type === "array" ? paths([field.items], at) : [])];
  });
}
async function report() {
  return JSON.parse(await readFile(path.resolve("fixtures/stage-2/report-parameters/response.json"), "utf8"));
}

describe("complete technical parameters, not shortened conceptual examples", () => {
  it("retains the full report response, column variants, dynamic dictionaries, applied settings and states", async () => {
    const response = await report();
    const request = { reportId: "100001", dateRange: { start: "2026-11-01", end: "2026-11-01" },
      dimensions: [{ fieldId: "ad-date", granularity: "day" }], metrics: [{ fieldId: "ad-cost" }],
      page: 1, pageSize: 20, sort: [{ columnKey: "metric:ad-cost", direction: "desc" }] };
    const prd = parsePrd(`## POST /reports/query
### 请求结构示例
\`\`\`json
${JSON.stringify(request, null, 2)}
\`\`\`
### 响应结构示例
\`\`\`json
${JSON.stringify(response, null, 2)}
\`\`\``);
    const source = await demo(), contract = buildContract({ project: "报表", prd, demo: source, conventions });
    const markdown = renderContractMd({ contract, ...buildCoverage({ contract, prd, demo: source }) });
    expect(examples(markdown)).toEqual([request, response]);
    expect(paths(contract.endpoints[0]!.response.fields)).toEqual(expect.arrayContaining([
      "columns[].columnKey", "columns[].cohortDay", "rows[]", "summary.values", "pageSize",
      "sort[].direction", "applied.calculation.wechatShareBasis", "permissions.canEditPreset", "state.message",
    ]));
    expect(contract.endpoints[0]!.response.fields.every(field => field.extensions?.["x-required-unknown"])).toBe(true);
    expect(markdown).not.toContain("&#x20;");
    expect(markdown).not.toContain('"响应":');
    expect(markdown).not.toContain('"请求":');
    expect(contract.endpoints).toHaveLength(1);
  });
  it("keeps meaningful content in nested table examples and exposes array item parameters", async () => {
    const prd = parsePrd(`## POST /query
### 响应参数
| 参数 | 类型 | 必返 | 说明 | 示例 |
|---|---|---|---|---|
| columns | array | 是 | 报表列 | [{"fieldId":"ad-date","kind":"dimension"},{"fieldId":"ad-cost","kind":"metric"}] |
| summary | object | 是 | 汇总 | {"rowCount":2,"values":{"cost":"2000.00"}} |`);
    const contract = buildContract({ project: "报表", prd, demo: await demo(), conventions });
    expect(examples(renderContractMd({ contract }))[0]).toEqual({
      columns: [{ fieldId: "ad-date", kind: "dimension" }, { fieldId: "ad-cost", kind: "metric" }],
      summary: { rowCount: 2, values: { cost: "2000.00" } },
    });
    expect(paths(contract.endpoints[0]!.response.fields)).toContain("columns[].fieldId");
    expect(prd.unknowns.some(item => item.includes("示例未解析"))).toBe(false);
  });
  it("does not expose combined example labels as actual request/response wrappers", async () => {
    const prd = parsePrd(`## POST /query
\`\`\`json
{"请求":{"reportId":"100001"},"响应":{"total":2,"state":{"key":"ready"}}}
\`\`\``);
    const contract = buildContract({ project: "报表", prd, demo: await demo(), conventions });
    expect(examples(renderContractMd({ contract }))).toEqual([{ reportId: "100001" }, { total: 2, state: { key: "ready" } }]);
  });
  it("reports malformed escaped JSON without treating it as a parameter contract", () => {
    const prd = parsePrd('## POST /query\n### 请求参数\n```json\n{\\\n&#x20;"报表标识":"100001"\\\n}\n```');
    expect(prd.fields).toEqual([]);
    expect(prd.unknowns.some(item => item.includes("JSON 代码块无法解析"))).toBe(true);
  });
  it("preserves multi-item Demo mock examples and dynamic row keys beyond individual bindings", async () => {
    const value = await report();
    const source = await demo(`<script setup>const report = ${JSON.stringify(value)};</script>
<template><div>{{ report.reportId }}{{ report.columns }}{{ report.rows }}{{ report.summary }}
{{ report.applied }}{{ report.permissions }}{{ report.state }}{{ report.pageSize }}</div></template>`);
    const contract = buildContract({ project: "报表", prd: parsePrd("# 报表"), demo: source, conventions });
    const results = examples(renderContractMd({ contract }));
    const columns = results.find(item => Array.isArray(item.columns))!.columns;
    expect(columns).toEqual(value.columns);
    expect(results.find(item => Array.isArray(item.rows))!.rows).toEqual(value.rows);
    expect(results.find(item => item.applied)!.applied).toEqual(value.applied);
    expect(results.find(item => item.state)!.state).toEqual(value.state);
    expect(results.find(item => item.permissions)!.permissions).toEqual(value.permissions);
    expect(results.find(item => item.summary)!.summary).toEqual(value.summary);
  });
  it("keeps business rules inside request/response sections without duplicating JSON blocks", async () => {
    const prd = parsePrd(`## POST /reports/query
### 请求参数
统计日期不能为空；导出沿用本次查询口径，不能只导出当前页。
\`\`\`json
{"reportId":"100001"}
\`\`\`
### 响应参数
汇总按全量结果计算；没有导出权限时返回 canExport=false，不影响查看。
\`\`\`json
{"permissions":{"canExport":false},"state":{"key":"ready","message":""}}
\`\`\``);
    const contract = buildContract({ project: "报表", prd, demo: await demo(), conventions });
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("导出沿用本次查询口径，不能只导出当前页");
    expect(markdown).toContain("汇总按全量结果计算");
    expect(markdown).toContain("没有导出权限时返回 canExport=false");
    expect(examples(markdown)).toEqual([{ reportId: "100001" },
      { permissions: { canExport: false }, state: { key: "ready", message: "" } }]);
    expect(markdown).not.toContain('业务依据**：\\`\\`\\`');
  });
  it("aligns example object keys to explicitly configured parameter naming without losing array variants", async () => {
    const prd = parsePrd('## POST /query\n### 响应参数\n```json\n{"columns":[{"fieldId":"A"},{"fieldId":"B"}]}\n```');
    const contract = buildContract({ project: "报表", prd, demo: await demo(), conventions: { ...conventions, namingStyle: "snake_case" } });
    expect(examples(renderContractMd({ contract }))).toEqual([{ columns: [{ field_id: "A" }, { field_id: "B" }] }]);
  });
  it("publishes one document with complete examples, nested parameters and independent audits", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "report-contract-"));
    try {
      const response = await report(), tool = toolRegistry.find(tool => tool.name === "run_pipeline")!;
      const result = await tool.execute({ project: "report-contract", feature: "报表查询", conventions,
        prd: { text: `## POST /reports/query\n### 响应结构示例\n\`\`\`json\n${JSON.stringify(response)}\n\`\`\`` },
        demo: { path: path.resolve("fixtures/stage-2/report-parameters") }, outputDirectory: directory });
      const pipeline = result.pipeline;
      expect(examples(pipeline.document1)).toEqual([response]);
      expect([...pipeline.document1.matchAll(/^## (.+)$/gm)].slice(0, 3).map(match => match[1]))
        .toEqual(["文档说明", "接口需求总览", "前端交互与接口映射"]);
      const atomic = await toolRegistry.find(tool => tool.name === "render_contract_md")!.execute({
        contract: pipeline.frontend, feature: pipeline.feature, coverage: pipeline.coverage, apiInventory: pipeline.apiInventory,
        quality: pipeline.quality,
        sourcePaths: { demoRoot: path.resolve("fixtures/stage-2/report-parameters") },
      });
      expect(atomic.markdown).toBe(pipeline.document1);
      expect(await readFile(pipeline.outputs!.document1File, "utf8")).toBe(pipeline.document1);
      expect(pipeline).not.toHaveProperty("document2");
      expect(JSON.parse(await readFile(pipeline.outputs!.qualityFile, "utf8"))).toEqual(pipeline.quality);
      expect(JSON.parse(await readFile(pipeline.outputs!.fieldAuditFile, "utf8"))).toEqual(pipeline.fieldAudit);
      expect(JSON.parse(await readFile(path.join(pipeline.outputs!.analysisDirectory, "frontend.contract.json"), "utf8")))
        .toEqual(pipeline.frontend);
      expect(pipeline.apiInventory).toHaveLength(1);
      expect(pipeline.document1).toContain("permissions.canExport");
      expect(pipeline.document1).toContain("applied.calculation.wechatShareBasis");
    } finally {
      if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir())
        || !path.basename(directory).startsWith("report-contract-")) throw new Error("Unsafe report test cleanup");
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("evidenced English schema design and business analysis", () => {
  async function designInput() {
    const prd = parsePrd("# 报表\n## 功能说明\n请求包含报表标识、统计日期；响应包含列、权限和结果状态。支持导出。");
    const source = await demo(), evidence = prd.sections[2]!.evidence;
    const field = (parameterPath: string[], sourceLabel: string, type: BusinessField["type"],
      direction: BusinessField["direction"], example?: BusinessField["example"]): BusinessField => ({
      scope: "report", path: parameterPath, type, direction, required: null, nullable: false, enum: [],
      source: "prd", evidence, desc: sourceLabel, usage: [], confidence: 1,
      role: direction === "request" ? "submit" : "display",
      ...(example === undefined ? {} : { example }),
      design: { sourceLabel, reason: `依据业务概念设计 ${parameterPath.join(".")}，待联调确认` },
    });
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, demoHash: source.hash, requirements: [
      { id: "query", name: "查询报表", operation: "read", disposition: "api", reason: "查询业务", evidence: [evidence], targets: [], fields: [
        field(["reportId"], "报表标识", "string", "request", "100001"),
        field(["dateRange"], "统计日期", "object", "request", { start: "2026-11-04", end: "2026-11-05" }),
        field(["dateRange", "start"], "统计日期", "string", "request"),
        field(["dateRange", "end"], "统计日期", "string", "request"),
        field(["columns"], "列", "array", "response", [{ fieldId: "date", name: "日期" }, { fieldId: "cost", name: "消耗" }]),
        field(["columns", "$item"], "列", "object", "response"),
        field(["columns", "$item", "fieldId"], "列", "string", "response"),
        field(["columns", "$item", "name"], "列", "string", "response"),
        field(["permissions", "canView"], "权限", "boolean", "response", true),
        field(["state", "key"], "结果状态", "string", "response", "ready"),
      ] },
      { id: "export", name: "导出报表", operation: "export", disposition: "api", reason: "独立导出动作", evidence: [evidence], targets: [], fields: [] },
    ] };
    return { project: "报表", prd, demo: source, businessAnalysis };
  }
  it("accepts English technical proposals anchored to Chinese concepts while keeping all functions", async () => {
    const input = await designInput(), contract = buildContract(input);
    expect(contract.endpoints.map(endpoint => endpoint.name).sort()).toEqual(["导出报表", "查询报表"]);
    const query = contract.endpoints.find(endpoint => endpoint.name === "查询报表")!;
    expect(paths(query.request.fields)).toContain("reportId");
    expect(paths(query.response.fields)).toContain("permissions.canView");
    expect(query.request.fields.find(field => field.name === "reportId")).toMatchObject({
      confidence: 0.65, usedAt: [], extensions: { "x-field-design": { sourceLabel: "报表标识" } },
    });
    const markdown = renderContractMd({ contract }), json = examples(markdown);
    expect(json).toContainEqual({ dateRange: { start: "2026-11-04", end: "2026-11-05" }, reportId: "100001" });
    expect(json).toContainEqual({ columns: [{ fieldId: "date", name: "日期" }, { fieldId: "cost", name: "消耗" }],
      permissions: { canView: true }, state: { key: "ready" } });
    expect(markdown).toContain("技术名为建议，待后端确认");
    expect(markdown).toContain("业务概念：报表标识");
    expect(markdown).not.toContain('"报表标识":');
    expect(input.businessAnalysis.requirements[0]!.fields[0]!.confidence).toBe(1);
    expect(buildCoverage({ contract, prd: input.prd, demo: input.demo }).coverage.summary.conclusion).toBe("needs-review");
  });
  it("still rejects unsupported design anchors, forged quotes, Chinese wire keys and invented usage", async () => {
    for (const kind of ["anchor", "quote", "chinese", "usage"] as const) {
      const input = await designInput(), field = input.businessAnalysis.requirements[0]!.fields[0]!;
      if (kind === "anchor") field.design!.sourceLabel = "不存在的业务";
      if (kind === "quote") field.evidence = { type: "prd", file: "prd.md", loc: "L3", quote: "伪造" };
      if (kind === "chinese") field.path = ["报表标识"];
      if (kind === "usage") field.usage = [{ component: "Report.vue", screen: "报表", loc: "L1", role: "submit" }];
      expect(() => buildContract(input)).toThrow();
    }
  });
  it.each([0, 2])("accepts missed Demo functions with %i leading blank lines without inventing field access", async leadingBlankLines => {
    const source = await demo(`${"\n".repeat(leadingBlankLines)}<script setup>
function exportReport() {
  // 导出当前报表，需要报表标识；任务进度包含已处理条数。
  return createExportTask();
}
</script><template><main>报表</main></template>`);
    expect(source.sourceRecords![0]!.snippet).toContain("function exportReport()");
    expect(source.sourceRecords![0]!.loc).toBe(`L${leadingBlankLines + 1}-${leadingBlankLines + 6}`);
    const evidence = { type: "demo" as const, file: "Report.vue", loc: `L${leadingBlankLines + 3}`, snippet: "导出当前报表，需要报表标识；任务进度包含已处理条数。" };
    const prd = parsePrd("# 报表");
    const field: BusinessField = { scope: "export", path: ["progress", "processedCount"], type: "int", required: null,
      nullable: false, enum: [], desc: "已处理条数", role: "display", source: "demo-binding", evidence, confidence: 1,
      usage: [], direction: "response", design: { sourceLabel: "已处理条数", reason: "任务进度结构建议" }, example: 20 };
    const contract = buildContract({ project: "报表", prd, demo: source, businessAnalysis: {
      prdHash: prd.hash, demoHash: source.hash, requirements: [{ id: "export", name: "导出报表", operation: "export",
        disposition: "api", reason: "源代码函数业务依据", targets: [], evidence: [evidence], fields: [field] }],
    } });
    expect(contractSchema.safeParse(contract).success).toBe(true);
    const progress = contract.endpoints[0]!.response.fields[0]!;
    expect(progress.usedAt).toEqual([]);
    expect(progress.type === "object" && progress.children[0]!.usedAt).toEqual([]);
    expect(examples(renderContractMd({ contract }))).toEqual([{ progress: { processedCount: 20 } }]);
  });
  it("exposes the design capability in atomic MCP input/output rather than relying only on instructions", async () => {
    const input = await designInput(), tool = toolRegistry.find(tool => tool.name === "build_contract")!;
    const result = await tool.execute(input);
    expect(result.contract.endpoints.some(endpoint => paths(endpoint.request.fields).includes("reportId"))).toBe(true);
    expect(result.apiInventory.map(item => item.name)).toEqual(expect.arrayContaining(["查询报表", "导出报表"]));
    expect(tool.description).toContain("design=");
  });
});
