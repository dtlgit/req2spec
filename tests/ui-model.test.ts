import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { BusinessAnalysis } from "../packages/analysis-core/src/index.js";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { buildAnalysisQuality, buildContract, buildCoverage, buildFieldAudit, renderContractMd } from "../packages/contract-builder/src/index.js";
import { ArtifactStore, readAnalysis } from "../packages/mcp-server/src/tools/artifacts.js";

const transcript = `# 数据口径设置弹窗

## 控件与默认选中态
- 删除直播自然量：方形复选框，未勾选
- 删除代投渠道：方形复选框，已勾选并显示绿色对勾
- 返点：左侧标签，右侧两项单选，返点后为选中态
- 赠款：左侧标签，右侧两项单选，扣赠款后为选中态
- 研发分成：左侧标签，右侧两项单选，分成后为选中态
- 微信分成：左侧标签，右侧两项单选，分成前为选中态
- IAA 收入：左侧标签，右侧两项单选，不统计为选中态

## 交互
- 点击弹窗底部绿色应用按钮，保存当前全部分组选择
`;

const visualTranscript = [
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,10,80,16]", "原文：数据范围", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,44,120,20]", "原文：☐剔除直播自然量", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 240,44,120,20]", "原文：☑剔除代投渠道", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,100,80,16]", "原文：消耗口径", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,132,280,24]", "原文：返点　◉返点后　○返点前", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,163,310,24]", "原文：赠款　◉扣除赠款后　○扣除赠款前", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,224,80,16]", "原文：收入口径", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,256,305,24]", "原文：研发分成　◉研发分成后　○研发分成前", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,288,305,24]", "原文：微信分成　◉微信分成前　○微信分成后", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 12,320,285,24]", "原文：IAA 收入　◉不统计IAA　○统计IAA", "",
  "[IMAGE sha256:" + "a".repeat(64) + " 区域 340,376,130,34]", "原文：取消　应用",
].join("\n");

describe("unified input ui model", () => {
  it("reads 原文 checkbox/radio transcripts as one query panel, not a save form", () => {
    const prd = parsePrd(visualTranscript, "image-transcript.md");
    expect(prd.uiModel?.shape).toBe("collection");
    expect(prd.uiModel?.containers).toEqual([]);
    expect(prd.uiModel?.groups.map(group => group.label)).toEqual(
      ["数据范围", "返点", "赠款", "研发分成", "微信分成", "IAA 收入"]);
    expect(prd.uiModel?.groups[0]).toMatchObject({
      control: "checkbox", optionCount: 2,
      options: [{ label: "剔除直播自然量", selected: false }, { label: "剔除代投渠道", selected: true }],
    });
    expect(prd.uiModel?.groups[1]).toMatchObject({
      control: "radio", optionCount: 2,
      options: [{ label: "返点后", selected: true }, { label: "返点前", selected: false }],
    });
    expect(prd.needs?.map(need => [need.operation, need.name, need.trigger])).toEqual([
      ["read", "查询配置面板", "点击应用"],
    ]);
    expect(prd.unknowns.join("\n")).toContain("来源未标注页面或区域");
  });

  it("reads the control groups of any requirement source, including an image transcript", () => {
    const prd = parsePrd(transcript, "数据口径设置弹窗-效果图转写.md");
    expect(prd.uiModel?.shape).toBe("collection");
    expect(prd.uiModel?.containers).toEqual(["数据口径设置弹窗"]);
    expect(prd.uiModel?.groups.map(group => group.label)).toEqual(
      ["删除直播自然量", "删除代投渠道", "返点", "赠款", "研发分成", "微信分成", "IAA 收入"]);
    const rebate = prd.uiModel!.groups.find(group => group.label === "返点")!;
    expect(rebate.control).toBe("radio");
    expect(rebate.options).toEqual([{ label: "返点后", selected: true }]);
    expect(rebate.optionCount).toBe(2);
    expect(prd.uiModel!.groups[0]!.options).toEqual([{ label: "删除直播自然量", selected: false }]);
    expect(prd.uiModel!.groups[1]!.options).toEqual([{ label: "删除代投渠道", selected: true }]);
  });

  it("derives one read and one submit candidate for a homogeneous panel instead of one API per control", () => {
    const prd = parsePrd(transcript, "transcript.md");
    const contract = buildContract({ project: "数据报表", prd });
    expect(contract.endpoints.map(endpoint => [endpoint.extensions?.["x-operation"], endpoint.method]))
      .toEqual([["read", "GET"], ["update", "PATCH"]]);
    const groups = (contract.extensions?.["x-ui-model"] as { groups: { label: string; mapped: boolean }[] }).groups;
    expect(groups).toHaveLength(7);
    expect(groups.every(group => group.mapped === false)).toBe(true);
    expect(contract.openQuestions.join("\n")).toContain("尚未对应到请求或响应字段");
    expect(contract.openQuestions.join("\n")).not.toContain("未提供 Demo");
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("依据：需求材料（未取得实现证据）");
    expect(markdown).not.toContain("未提供 Demo");
    expect(markdown).not.toContain("未取得可明确归属的参数");
  });

  it("serves the digest skeleton in one read instead of five views", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "req2spec-digest-"));
    try {
      const store = new ArtifactStore(directory);
      const prd = parsePrd(transcript, "transcript.md");
      const ref = await store.put("prd", { analysis: prd, source: { text: transcript } });
      const digest = await readAnalysis(store, { ref, view: "digest" });
      expect(digest.complete).toBe(true);
      expect(digest.matchedRecords).toBe(1);
      const body = JSON.parse(digest.text) as Record<string, any>;
      expect(body.ui.shape).toBe("collection");
      expect(body.ui.groups).toHaveLength(7);
      expect(body.ui.groups[2].options).toEqual(["[x]返点后"]);
      expect(body.sections.map((section: any) => section.heading)).toContain("控件与默认选中态");
      expect(body.needs.map((need: any) => need.operation)).toEqual(["read", "update"]);
      // One bounded payload replaces five structural views; it embeds previews, never the whole source.
      expect(typeof body.note).toBe("string");
      expect(digest.totalChars).toBeLessThan(8000);
    } finally {
      if (path.dirname(path.resolve(directory)) === path.resolve(os.tmpdir())) await rm(directory, { recursive: true, force: true });
    }
  });

  it("blocks a collection panel that turns option values into its query request while the response stays empty", () => {
    const prd = parsePrd(visualTranscript, "image-transcript.md");
    const scope = prd.sections.find(section => section.heading === "数据范围")!;
    const cost = prd.sections.find(section => section.heading === "消耗口径")!;
    const revenue = prd.sections.find(section => section.heading === "收入口径")!;
    const buttons = prd.sections.find(section => section.heading === "取消")!;
    const group = (label: string) => prd.uiModel!.groups.find(item => item.label === label)!;
    const field = (path: string[], type: "object" | "string" | "boolean", desc: string,
      evidence: typeof scope.evidence, sourceLabel: string) => ({
      scope: "business:query", path, type, required: null, nullable: false, enum: [], desc,
      role: "filter" as const, source: "prd" as const, evidence, confidence: 0.6, usage: [], direction: "request" as const,
      design: { sourceLabel, reason: "按界面控件命名的建议字段" },
    });
    const paths = [
      ["dataScope"], ["dataScope", "excludeLiveNatural"], ["dataScope", "excludeAgencyChannel"],
      ["costCaliber"], ["costCaliber", "rebate"], ["costCaliber", "grant"],
      ["revenueCaliber"], ["revenueCaliber", "rndShare"], ["revenueCaliber", "wechatShare"], ["revenueCaliber", "includeIaa"],
    ];
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, requirements: [{
      id: "query", name: "查询数据口径报表", operation: "read", disposition: "api",
      reason: "筛选面板点击应用后按新口径查询报表",
      targets: prd.sections.map(section => section.id), evidence: prd.sections.map(section => section.evidence),
      frontend: { page: "数据口径设置弹窗", trigger: "点击应用", outcome: "按新口径重新查询并展示报表数据",
        preconditions: [], failures: [] },
      dataNeeds: [
        { id: "filters", label: "口径筛选", direction: "request", fieldPaths: paths, evidence: scope.evidence },
        { id: "result", label: "报表结果", direction: "response", fieldPaths: [],
          sourceGap: "截图只展示口径筛选项，未展示报表结果区", evidence: buttons.evidence },
      ],
      fields: [
        field(["dataScope"], "object", "数据范围设置组", scope.evidence, "数据范围"),
        field(["dataScope", "excludeLiveNatural"], "boolean", "是否剔除直播自然量", scope.evidence, "剔除直播自然量"),
        field(["dataScope", "excludeAgencyChannel"], "boolean", "是否剔除代投渠道", scope.evidence, "剔除代投渠道"),
        field(["costCaliber"], "object", "消耗口径设置组", cost.evidence, "消耗口径"),
        field(["costCaliber", "rebate"], "string", "返点口径", group("返点").evidence, "返点"),
        field(["costCaliber", "grant"], "string", "赠款口径", group("赠款").evidence, "赠款"),
        field(["revenueCaliber"], "object", "收入口径设置组", revenue.evidence, "收入口径"),
        field(["revenueCaliber", "rndShare"], "string", "研发分成口径", group("研发分成").evidence, "研发分成"),
        field(["revenueCaliber", "wechatShare"], "string", "微信分成口径", group("微信分成").evidence, "微信分成"),
        field(["revenueCaliber", "includeIaa"], "boolean", "是否统计 IAA 收入", group("IAA 收入").evidence, "IAA 收入"),
      ],
    }] };
    const build = { project: "数据分析平台", prd, businessAnalysis };
    const contract = buildContract(build), { coverage } = buildCoverage({ ...build, contract });
    const quality = buildAnalysisQuality({ ...build, contract, coverage });
    const count = (fields: any[]): number => fields.reduce((total, item) =>
      total + 1 + (item.type === "object" ? count(item.children) : item.type === "array" ? count([item.items]) : 0), 0);
    expect(contract.endpoints).toHaveLength(1);
    expect(contract.endpoints[0]!.method).toBe("GET");
    expect(contract.endpoints[0]!.extensions?.["x-operation"]).toBe("read");
    expect(count(contract.endpoints[0]!.request.fields)).toBe(10);
    expect(contract.endpoints.some(endpoint => endpoint.method === "PATCH")).toBe(false);
    expect(buildFieldAudit(contract).summary).toMatchObject({ dataNeeds: 2, modeled: 1, sourceGap: 1 });
    const codes = quality.issues.map(issue => issue.code);
    expect(codes).toContain("SOURCE_GAP_UNRESOLVED");
    expect(codes).toContain("OPTION_QUERY_NOT_MODELED");
    expect(codes).not.toContain("QUERY_CONTRACT_NOT_MODELED");
    expect(codes).not.toContain("WRITE_WITHOUT_PERSISTENCE_EVIDENCE");
    expect(quality.status).toBe("needs-review");
    const echoed = structuredClone(contract);
    echoed.endpoints[0]!.response.fields = echoed.endpoints[0]!.request.fields.map(({ location: _location, ...field }) => field);
    const echoIssues = buildAnalysisQuality({ ...build, contract: echoed, coverage }).issues;
    expect(echoIssues.some(issue => issue.code === "OPTION_QUERY_NOT_MODELED" && issue.message.includes("同构"))).toBe(true);
    const markdown = renderContractMd({ contract, coverage, quality });
    expect(markdown).toContain("| 未获取 |");
    expect(markdown).toContain("来源缺口：截图只展示口径筛选项");
  });

  it("models the settings panel as one request-free option query instead of a report query", () => {
    const prd = parsePrd(visualTranscript, "image-transcript.md");
    const scope = prd.sections.find(section => section.heading === "数据范围")!;
    const cost = prd.sections.find(section => section.heading === "消耗口径")!;
    const revenue = prd.sections.find(section => section.heading === "收入口径")!;
    const buttons = prd.sections.find(section => section.heading === "取消")!;
    const group = (label: string) => prd.uiModel!.groups.find(item => item.label === label)!;
    const values: Record<string, string> = {
      "剔除直播自然量": "excludeLiveNatural", "剔除代投渠道": "excludeAgencyChannel",
      "返点后": "after", "返点前": "before", "扣除赠款后": "after", "扣除赠款前": "before",
      "研发分成后": "after", "研发分成前": "before", "微信分成前": "before", "微信分成后": "after",
      "不统计IAA": "none", "统计IAA": "include",
    };
    const scopeCodes: Record<string, string> = {
      "数据范围": "data_scope", "返点": "rebate", "赠款": "gift", "研发分成": "rnd_share",
      "微信分成": "wechat_share", "IAA 收入": "iaa",
    };
    const groups = ["数据范围", "返点", "赠款", "研发分成", "微信分成", "IAA 收入"].map(label => ({
      label, scopeCode: scopeCodes[label]!, options: group(label).options.map(option => ({ label: option.label, value: values[option.label]! })),
    }));
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, requirements: [{
      id: "queryOptions", name: "查询数据口径设置", operation: "read", disposition: "api",
      reason: "弹窗渲染服务端配置的口径分组与选项；点击应用后的报表重查是另一接口，来源未展示结果区",
      targets: [...prd.sections.map(section => section.id), ...(prd.needs ?? []).map(need => need.key)],
      evidence: [scope.evidence, cost.evidence, revenue.evidence, buttons.evidence],
      frontend: { page: "数据口径设置弹窗", trigger: "在弹窗内勾选剔除项或切换单选口径后点击“应用”",
        outcome: "报表按所选口径重新查询并刷新展示对应统计数据", preconditions: [], failures: [] },
      optionQuery: { name: "查询数据口径设置", method: "GET", path: "/data-scopes", resourceType: "caliber",
        responseContainer: "list", groups },
    }] };
    const build = { project: "数据分析平台", prd, businessAnalysis };
    const contract = buildContract(build), { coverage } = buildCoverage({ ...build, contract });
    const quality = buildAnalysisQuality({ ...build, contract, coverage });
    expect(contract.endpoints).toHaveLength(1);
    const endpoint = contract.endpoints[0]!;
    expect([endpoint.method, endpoint.path]).toEqual(["GET", "/data-scopes"]);
    expect(endpoint.request.fields).toEqual([]);
    expect(endpoint.response.envelope).toBe(true);
    expect(endpoint.response.fields.map(field => field.name)).toEqual(["code", "message", "data"]);
    const data = endpoint.response.fields.find(field => field.name === "data")!;
    expect(data.type === "object" && data.children.map(field => field.name)).toEqual(["list"]);
    const option = data.type === "object" ? data.children[0]! : undefined;
    expect(option?.type === "array" && option.items.type === "object" && option.items.children.map(field => field.name))
      .toEqual(["query_name", "resource_type", "options", "has_more"]);
    expect(quality.issues.filter(issue => issue.severity === "blocking")).toEqual([]);
    expect(quality.issues.map(issue => issue.code)).not.toContain("RESTFUL_STYLE_DRIFT");
    const verbPath = structuredClone(contract);
    verbPath.endpoints[0]!.path = "/getDataScope";
    expect(buildAnalysisQuality({ ...build, contract: verbPath, coverage }).issues.map(issue => issue.code))
      .toContain("RESTFUL_STYLE_DRIFT");
    const markdown = renderContractMd({ contract, coverage, quality });
    expect(markdown).toContain("**请求方式**：GET");
    expect(markdown).toContain("**接口路径**：/data-scopes");
    expect(markdown).toContain("**请求参数**：无");
    expect(markdown).toContain("data.list\\[\\].query_name");
    expect(markdown).toContain("data.list\\[\\].options\\[\\].meta.scope_code");
    expect(markdown).toContain('"has_more": false');
    expect(markdown).toContain('"code": 0');
    expect(markdown).toContain('"message": "success"');
    expect(markdown).not.toContain("| 未声明 |");
    expect(markdown).not.toContain("dataScope");
    expect(markdown).not.toContain("必填/必返性未声明");
  });
});
