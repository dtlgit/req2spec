import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type BusinessAnalysis } from "../packages/analysis-core/src/index.js";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { buildAnalysisQuality, buildContract, buildCoverage, buildFieldAudit, renderContractMd } from "../packages/contract-builder/src/index.js";
import { runWorkflow } from "../packages/workflow-core/src/index.js";
import { toolRegistry } from "../packages/mcp-server/src/tools/registry.js";

const text = `# 账户
页面异常时保留重试入口。
处理中不重复发送请求。
## 查询账户
用户在账户页点击查询按钮，提交 account_id，展示 success。
### 请求参数
| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| account_id | string | 是 | 账户标识 |
### 响应参数
| 参数 | 类型 | 必返 | 说明 |
|---|---|---|---|
| success | boolean | 是 | 查询结果 |`;
function input() {
  const prd = parsePrd(text);
  const evidence = prd.sections.find(section => section.text.includes("点击查询按钮"))!.evidence;
  const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, requirements: [{
    id: "query", name: "查询账户", operation: "read", disposition: "api", reason: "查询账户并展示结果",
    targets: [...prd.sections.map(section => section.id), ...(prd.frontendScenarios ?? []).map(scenario => scenario.id),
      ...(prd.needs ?? []).map(need => need.key), ...prd.endpoints.map(endpoint => endpoint.key)],
    evidence: prd.sections.map(section => section.evidence),
    frontend: { page: "账户页", trigger: "点击查询按钮", outcome: "展示 success", preconditions: [], failures: [] },
    dataNeeds: [
      { id: "account", label: "账户标识", direction: "request", fieldPaths: [["account_id"]], evidence },
      { id: "result", label: "查询结果", direction: "response", fieldPaths: [["success"]], evidence },
    ], fields: [],
  }] };
  return { project: "quality", prd, businessAnalysis };
}
function audit(value = input()) {
  const contract = buildContract(value), { coverage } = buildCoverage({ ...value, contract });
  return { contract, coverage, quality: buildAnalysisQuality({ ...value, contract, coverage }) };
}

const visualText = `[IMAGE sha256:${"a".repeat(64)} 区域 12,10,80,16]
原文：数据范围
不确定：无

[IMAGE sha256:${"a".repeat(64)} 区域 12,44,120,20]
原文：☑剔除代投渠道
不确定：无

[IMAGE sha256:${"a".repeat(64)} 区域 340,376,130,34]
原文：取消　应用
不确定：无`;

function visualInput() {
  const prd = parsePrd(visualText, "截图转写.md");
  const [scope, buttons] = prd.sections;
  // Consecutive image regions merge into one section, so the checkbox label shares the first section quote.
  return { project: "数据分析", prd, scope: scope!, checkbox: scope!, buttons: buttons! };
}

describe("independent analysis quality checks", () => {
  it("marks static-only extraction as an unverified draft", () => {
    const value = input(), contract = buildContract({ project: value.project, prd: value.prd });
    const { coverage } = buildCoverage({ contract, prd: value.prd });
    const quality = buildAnalysisQuality({ contract, prd: value.prd, coverage });
    expect(quality.status).toBe("draft");
    expect(quality.issues.map(issue => issue.code)).toContain("SEMANTIC_ANALYSIS_MISSING");
    expect(quality.summary.accuracyClaim).toBe("not-measured");
  });
  it("passes evidenced section, interaction and field checks without claiming accuracy", () => {
    const { quality } = audit();
    expect(quality).toMatchObject({ status: "checks-passed", summary: {
      blocking: 0, reviewedSections: input().prd.sections.length, accuracyClaim: "not-measured",
    } });
  });
  it("does not let a partial quote account for substantive top-level requirements", () => {
    const value = input(), requirement = value.businessAnalysis.requirements[0]!;
    const section = value.prd.sections[1]!;
    requirement.targets = requirement.targets.filter(target => target !== section.id);
    requirement.evidence = requirement.evidence.filter(item => item !== section.evidence);
    requirement.evidence.push({ ...section.evidence, loc: "L2", quote: "页面异常时保留重试入口。" });
    const { quality } = audit(value);
    expect(quality.issues).toContainEqual(expect.objectContaining({
      code: "SOURCE_NOT_REVIEWED", severity: "blocking", subject: section.id,
    }));
    expect(quality.status).toBe("needs-review");
  });
  it("requires a modeled frontend interaction and declared data obligations", () => {
    const value = input();
    delete value.businessAnalysis.requirements[0]!.frontend;
    delete value.businessAnalysis.requirements[0]!.dataNeeds;
    const { quality } = audit(value);
    expect(quality.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(["INTERACTION_NOT_MODELED", "FIELD_NOT_MODELED"]));
  });
  it("blocks fields missing from the final contract", () => {
    const value = input();
    value.businessAnalysis.requirements[0]!.dataNeeds![1]!.fieldPaths = [["missingResult"]];
    expect(audit(value).quality.issues).toContainEqual(expect.objectContaining({
      code: "FIELD_NOT_MODELED", subject: "data-need:query:result", severity: "blocking",
    }));
  });
  it("blocks unknown nested types but retains unknown requiredness as a warning", () => {
    const value = input(), { contract, coverage } = audit(value);
    contract.endpoints[0]!.request.fields[0]!.required = null;
    const warnings = buildAnalysisQuality({ ...value, contract, coverage });
    expect(warnings.status).toBe("checks-passed");
    expect(warnings.issues.map(issue => issue.code)).toContain("FIELD_FACT_UNCONFIRMED");
    const scalar = contract.endpoints[0]!.response.fields[0]!;
    contract.endpoints[0]!.response.fields = [{ ...scalar, type: "object", children: [{ ...scalar, type: "unknown" }] }];
    const unknown = buildAnalysisQuality({ ...value, contract, coverage });
    expect(unknown.status).toBe("needs-review");
    expect(unknown.issues).toContainEqual(expect.objectContaining({
      code: "FIELD_NOT_MODELED", subject: `${contract.endpoints[0]!.id}:response:success.success:type`, severity: "blocking",
    }));
  });
  it("warns when a citation claims a range far wider than its own quote", () => {
    const value = input(), requirement = value.businessAnalysis.requirements[0]!;
    requirement.evidence = [...requirement.evidence, { type: "prd", file: "prd.md", loc: "L1-L14", quote: "页面异常时保留重试入口。" }];
    const { quality } = audit(value);
    expect(quality.issues).toContainEqual(expect.objectContaining({
      code: "EVIDENCE_RANGE_LOOSE", severity: "warning", subject: "business:query:L1-L14",
    }));
    expect(quality.status).toBe("checks-passed");
  });
  it("reports unconfirmed requiredness once per endpoint and flags naming drift against conventions", () => {
    const value = input(), requirement = value.businessAnalysis.requirements[0]!;
    const evidence = requirement.dataNeeds![0]!.evidence;
    const design = (sourceLabel: string) => ({ sourceLabel, reason: "界面控件对应的建议英文名" });
    requirement.fields = [
      { scope: "business:query", path: ["filterOptions"], type: "object", required: null, nullable: false, enum: [],
        desc: "筛选选项", role: "submit", source: "prd", evidence, confidence: 0.6, usage: [], direction: "request",
        design: design("点击查询按钮") },
      { scope: "business:query", path: ["filterOptions", "accountId"], type: "string", required: null, nullable: false, enum: [],
        desc: "账户标识", role: "submit", source: "prd", evidence, confidence: 0.6, usage: [], direction: "request",
        design: design("点击查询按钮") },
    ];
    const { quality } = audit(value);
    const codes = quality.issues.map(issue => issue.code);
    expect(quality.issues.filter(issue => issue.code === "FIELD_FACT_UNCONFIRMED")).toHaveLength(1);
    expect(quality.issues.find(issue => issue.code === "FIELD_FACT_UNCONFIRMED")!.subject).toMatch(/:required$/);
    expect(codes).toContain("NAMING_CONVENTION_DRIFT");
    expect(quality.issues.find(issue => issue.code === "NAMING_CONVENTION_DRIFT")!.message).toContain("filterOptions");
  });
  it("continues to reject stale hashes, forged quotes and unknown targets before audit", () => {
    for (const kind of ["hash", "quote", "target"] as const) {
      const value = input();
      if (kind === "hash") value.businessAnalysis.prdHash = `sha256:${"0".repeat(64)}`;
      if (kind === "quote") value.businessAnalysis.requirements[0]!.evidence[0] = {
        ...value.prd.sections[0]!.evidence, quote: "invented",
      };
      if (kind === "target") value.businessAnalysis.requirements[0]!.targets.push("invented");
      expect(() => audit(value)).toThrow();
    }
  });
  it("publishes strict successes through the MCP handler and leaves old outputs intact on failure", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "analysis-quality-"));
    try {
      const value = input(), pipeline = { project: value.project, feature: "query", requirements: { text },
        businessAnalysis: value.businessAnalysis, qualityMode: "strict", outputDirectory: directory };
      const tool = toolRegistry.find(tool => tool.name === "run_pipeline")!;
      const published = (await tool.execute(pipeline)).pipeline;
      expect(published.quality.status).toBe("checks-passed");
      const previous = await readFile(published.outputs!.document1File, "utf8");
      const pointer = await readFile(published.outputs!.latestFile, "utf8");
      const runs = await readdir(path.join(published.outputs!.analysisDirectory, "runs"));
      await expect(runWorkflow({ pipeline: { ...pipeline, businessAnalysis: undefined,
        ...published.publication!.updateTarget } })).rejects.toThrow("Quality gate blocked");
      expect(await readFile(published.outputs!.document1File, "utf8")).toBe(previous);
      expect(await readFile(published.outputs!.latestFile, "utf8")).toBe(pointer);
      expect(await readdir(path.join(published.outputs!.analysisDirectory, "runs"))).toEqual(runs);
      await expect(runWorkflow({ pipeline: { ...pipeline, feature: "new", businessAnalysis: undefined } }))
        .rejects.toThrow("Quality gate blocked");
      expect(await readdir(path.join(directory, "quality-new"))).toEqual(["分析文件"]);
    } finally {
      const resolved = path.resolve(directory);
      if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith("analysis-quality-")) {
        throw new Error("Unsafe quality test cleanup");
      }
      await rm(resolved, { recursive: true, force: true });
    }
  });
});

describe("query-first and source-gap gates", () => {
  it("blocks a write endpoint derived only from an apply button", () => {
    const value = visualInput();
    const businessAnalysis: BusinessAnalysis = { prdHash: value.prd.hash, requirements: [{
      id: "save", name: "保存数据口径", operation: "update", disposition: "api", reason: "点击应用保存",
      targets: value.prd.sections.map(section => section.id), evidence: value.prd.sections.map(section => section.evidence),
      frontend: { page: "数据口径弹窗", trigger: "点击应用", outcome: "保存口径", preconditions: [], failures: [] },
      dataNeeds: [{ id: "submit", label: "提交口径", direction: "request",
        fieldPaths: [["dataScope"], ["dataScope", "excludeAgencyChannel"]], evidence: value.scope.evidence }],
      fields: [
        { scope: "business:save", path: ["dataScope"], type: "object", required: null, nullable: false, enum: [],
          desc: "数据范围分组", role: "submit", source: "prd", evidence: value.scope.evidence, confidence: 0.6,
          usage: [], direction: "request", design: { sourceLabel: "数据范围", reason: "分组标题" } },
        { scope: "business:save", path: ["dataScope", "excludeAgencyChannel"], type: "boolean", required: null, nullable: false,
          enum: [], desc: "剔除代投渠道", role: "submit", source: "prd", evidence: value.checkbox.evidence, confidence: 0.6,
          usage: [], direction: "request", design: { sourceLabel: "剔除代投渠道", reason: "复选框文案" } },
      ],
    }] };
    const build = { project: value.project, prd: value.prd, businessAnalysis };
    const contract = buildContract(build), { coverage } = buildCoverage({ ...build, contract });
    const quality = buildAnalysisQuality({ ...build, contract, coverage });
    expect(contract.endpoints).toHaveLength(1);
    expect(contract.endpoints[0]!.method).toBe("PATCH");
    expect(quality.issues).toContainEqual(expect.objectContaining({
      code: "WRITE_WITHOUT_PERSISTENCE_EVIDENCE", severity: "blocking", endpointId: contract.endpoints[0]!.id,
    }));
  });

  it("blocks a query that claims saved-config echo without source evidence", () => {
    const value = visualInput();
    const businessAnalysis: BusinessAnalysis = { prdHash: value.prd.hash, requirements: [{
      id: "echo", name: "打开弹窗时回显已保存口径", operation: "read", disposition: "api", reason: "回显配置",
      targets: value.prd.sections.map(section => section.id), evidence: value.prd.sections.map(section => section.evidence),
      frontend: { page: "数据口径弹窗", trigger: "打开弹窗", outcome: "回显口径", preconditions: [], failures: [] },
      dataNeeds: [{ id: "show", label: "回显口径", direction: "response",
        fieldPaths: [["dataScope"], ["dataScope", "excludeAgencyChannel"]], evidence: value.scope.evidence }],
      fields: [
        { scope: "business:echo", path: ["dataScope"], type: "object", required: null, nullable: false, enum: [],
          desc: "数据范围分组", role: "display", source: "prd", evidence: value.scope.evidence, confidence: 0.6,
          usage: [], direction: "response", design: { sourceLabel: "数据范围", reason: "分组标题" } },
        { scope: "business:echo", path: ["dataScope", "excludeAgencyChannel"], type: "boolean", required: null, nullable: false,
          enum: [], desc: "剔除代投渠道", role: "display", source: "prd", evidence: value.checkbox.evidence, confidence: 0.6,
          usage: [], direction: "response", design: { sourceLabel: "剔除代投渠道", reason: "复选框文案" } },
      ],
    }] };
    const build = { project: value.project, prd: value.prd, businessAnalysis };
    const contract = buildContract(build), { coverage } = buildCoverage({ ...build, contract });
    const quality = buildAnalysisQuality({ ...build, contract, coverage });
    expect(quality.issues).toContainEqual(expect.objectContaining({
      code: "QUERY_CONTRACT_NOT_MODELED", severity: "blocking", endpointId: contract.endpoints[0]!.id,
    }));
  });

  it("records an unobserved query response as a source gap instead of inventing fields", () => {
    const value = visualInput();
    const businessAnalysis: BusinessAnalysis = { prdHash: value.prd.hash, requirements: [{
      id: "query", name: "查询数据口径报表", operation: "read", disposition: "api", reason: "按口径查询报表",
      targets: value.prd.sections.map(section => section.id), evidence: value.prd.sections.map(section => section.evidence),
      frontend: { page: "数据口径弹窗", trigger: "点击应用", outcome: "按新口径展示报表数据", preconditions: [], failures: [] },
      dataNeeds: [
        { id: "filters", label: "口径筛选", direction: "request",
          fieldPaths: [["dataScope"], ["dataScope", "excludeAgencyChannel"]], evidence: value.scope.evidence },
        { id: "result", label: "报表结果", direction: "response", fieldPaths: [],
          sourceGap: "截图只展示口径筛选项，未展示报表结果区", evidence: value.buttons.evidence },
      ],
      fields: [
        { scope: "business:query", path: ["dataScope"], type: "object", required: null, nullable: false, enum: [],
          desc: "数据范围分组", role: "filter", source: "prd", evidence: value.scope.evidence, confidence: 0.6,
          usage: [], direction: "request", design: { sourceLabel: "数据范围", reason: "分组标题" } },
        { scope: "business:query", path: ["dataScope", "excludeAgencyChannel"], type: "boolean", required: null, nullable: false,
          enum: [], desc: "剔除代投渠道", role: "filter", source: "prd", evidence: value.checkbox.evidence, confidence: 0.6,
          usage: [], direction: "request", design: { sourceLabel: "剔除代投渠道", reason: "复选框文案" } },
      ],
    }] };
    const build = { project: value.project, prd: value.prd, businessAnalysis };
    const contract = buildContract(build), { coverage } = buildCoverage({ ...build, contract });
    const quality = buildAnalysisQuality({ ...build, contract, coverage });
    expect(buildFieldAudit(contract).summary).toMatchObject({ dataNeeds: 2, modeled: 1, sourceGap: 1 });
    expect(quality.issues).toContainEqual(expect.objectContaining({ code: "SOURCE_GAP_UNRESOLVED", severity: "blocking" }));
    expect(quality.issues.map(issue => issue.code)).not.toContain("QUERY_CONTRACT_NOT_MODELED");
    expect(quality.status).toBe("needs-review");
    const markdown = renderContractMd({ contract, coverage, quality });
    expect(markdown).toContain("| 未获取 |");
    expect(markdown).toContain("来源缺口：截图只展示口径筛选项");
  });
});
