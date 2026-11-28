import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type BusinessAnalysis } from "../packages/analysis-core/src/index.js";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { buildAnalysisQuality, buildContract, buildCoverage, renderContractMd } from "../packages/contract-builder/src/index.js";
import { getReviewQueue } from "../packages/workflow-core/src/index.js";

// One settings screenshot, two interfaces: the smallest realistic input for this tool.
// The budget below fails when recording detail grows faster than the requirement itself.
const image = `[IMAGE sha256:${"a".repeat(64)}`;
const transcript = [
  `${image} 区域 14,12,120,24]`, "原文：数据范围", "不确定：无", "",
  `${image} 区域 14,52,190,26]`, "原文：☐ 剔除直播自然量", "不确定：无", "",
  `${image} 区域 238,52,190,26]`, "原文：☑ 剔除代投渠道", "不确定：无", "",
  `${image} 区域 14,106,120,24]`, "原文：消耗口径", "不确定：无", "",
  `${image} 区域 14,146,330,28]`, "原文：返点　◉ 返点后　○ 返点前", "不确定：无", "",
  `${image} 区域 14,178,330,28]`, "原文：赠款　◉ 扣赠款后　○ 扣赠款前", "不确定：无", "",
  `${image} 区域 14,230,120,24]`, "原文：收入口径", "不确定：无", "",
  `${image} 区域 14,268,330,28]`, "原文：研发分成　◉ 分成后　○ 分成前", "不确定：无", "",
  `${image} 区域 14,300,330,28]`, "原文：微信分成　◉ 分成前　○ 分成后", "不确定：无", "",
  `${image} 区域 14,332,330,28]`, "原文：IAA 收入　◉ 不统计　○ 统计", "不确定：无", "",
  `${image} 区域 338,370,126,44]`, "原文：取消　应用", "不确定：无",
].join("\n");

function scenario() {
  const prd = parsePrd(transcript, "统计口径弹窗截图转写.md");
  const find = (needle: string) => prd.sections.find(section => section.text.includes(needle))!;
  const labels = ["数据范围", "消耗口径", "收入口径"].map(find);
  const controls = ["剔除直播自然量", "剔除代投渠道", "返点", "赠款", "研发分成", "微信分成", "IAA 收入"].map(find);
  const buttons = find("取消");
  const field = (scope: string, parts: string[], type: "object" | "string" | "boolean", desc: string,
    sourceLabel: string, evidence: (typeof prd.sections)[number]["evidence"], direction: "request" | "response", values: string[] = []) => ({
    scope, path: parts, type, required: null, nullable: false, enum: values, desc,
    role: (direction === "request" ? "submit" : "display") as "submit" | "display", source: "prd" as const,
    evidence, confidence: 0.6, usage: [], direction, design: { sourceLabel, reason: "界面控件对应的建议英文名" },
  });
  const shape = (scope: string, direction: "request" | "response") => [
    field(scope, ["dataRange"], "object", "数据范围分组", "数据范围", find("数据范围").evidence, direction),
    field(scope, ["dataRange", "excludeLiveNatural"], "boolean", "是否剔除直播自然量", "剔除直播自然量", find("剔除直播自然量").evidence, direction),
    field(scope, ["dataRange", "excludeAgencyChannel"], "boolean", "是否剔除代投渠道", "剔除代投渠道", find("剔除代投渠道").evidence, direction),
    field(scope, ["consumptionBasis"], "object", "消耗口径分组", "消耗口径", find("消耗口径").evidence, direction),
    field(scope, ["consumptionBasis", "rebate"], "string", "返点口径", "返点", find("返点").evidence, direction, ["返点后", "返点前"]),
    field(scope, ["consumptionBasis", "gift"], "string", "赠款口径", "赠款", find("赠款").evidence, direction, ["扣赠款后", "扣赠款前"]),
    field(scope, ["revenueBasis"], "object", "收入口径分组", "收入口径", find("收入口径").evidence, direction),
    field(scope, ["revenueBasis", "rdShare"], "string", "研发分成口径", "研发分成", find("研发分成").evidence, direction, ["分成后", "分成前"]),
    field(scope, ["revenueBasis", "wechatShare"], "string", "微信分成口径", "微信分成", find("微信分成").evidence, direction, ["分成前", "分成后"]),
    field(scope, ["revenueBasis", "iaa"], "string", "IAA 收入口径", "IAA 收入", find("IAA 收入").evidence, direction, ["不统计", "统计"]),
  ];
  const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, requirements: [
    { id: "stat-read", name: "读取统计口径设置", operation: "read", disposition: "api",
      reason: "弹窗回显数据范围与五组口径的当前值，需要服务端保存并在打开弹窗时读取",
      targets: [...labels, ...controls].map(section => section.id), evidence: [...labels, ...controls].map(section => section.evidence),
      frontend: { page: "统计口径设置弹窗", trigger: "打开弹窗", outcome: "按返回值回显勾选与选中项", preconditions: [], failures: [] },
      dataNeeds: [{ id: "read-values", label: "当前口径选中值", direction: "response",
        fieldPaths: [["dataRange"], ["consumptionBasis"], ["revenueBasis"]], evidence: find("数据范围").evidence }],
      fields: shape("business:stat-read", "response") },
    { id: "stat-save", name: "保存统计口径设置", operation: "update", disposition: "api",
      reason: "点击应用按钮提交数据范围勾选与五组口径",
      targets: [buttons.id], evidence: [buttons.evidence],
      frontend: { page: "统计口径设置弹窗", trigger: "点击「应用」", outcome: "口径按所选值保存", preconditions: [], failures: [] },
      dataNeeds: [{ id: "save-values", label: "提交口径选中值", direction: "request",
        fieldPaths: [["dataRange"], ["consumptionBasis"], ["revenueBasis"]], evidence: buttons.evidence }],
      fields: shape("business:stat-save", "request") },
    { id: "stat-cancel", name: "取消按钮关闭弹窗", disposition: "frontend-only",
      reason: "取消只关闭弹窗，未显示需要服务端数据", targets: [], evidence: [buttons.evidence],
      frontend: { page: "统计口径设置弹窗", trigger: "点击「取消」", outcome: "弹窗关闭", preconditions: [], failures: [] } },
  ] };
  return { prd, businessAnalysis };
}

describe("complexity budget for a single-screen requirement", () => {
  it("keeps document size, accounting items and review candidates proportional to the source", () => {
    const { prd, businessAnalysis } = scenario();
    const contract = buildContract({ project: "广告数据报表", prd, businessAnalysis });
    const { coverage, apiInventory } = buildCoverage({ contract, prd, businessAnalysis });
    const quality = buildAnalysisQuality({ contract, prd, coverage });
    const markdown = renderContractMd({ contract, coverage, apiInventory, quality });
    const sourceLines = (transcript.match(/原文：/g) ?? []).length;
    const openItems = coverage.summary.pending + coverage.summary.candidate;
    const endpoints = contract.endpoints.length;
    const body = markdown.split("\n").filter(line => line.trim()).length;

    // One screenshot must not produce a document nobody reads: ~530 chars per source line today.
    expect(markdown.length / sourceLines).toBeLessThanOrEqual(600);
    // Attributed sections and fields are accounted for, not queued for review.
    expect(openItems).toBeLessThanOrEqual(endpoints + 1);
    expect(coverage.summary.attributed).toBeGreaterThanOrEqual(sourceLines);
    // The same shape is defined once; the second interface references it.
    expect(markdown.match(/字段同构/g) ?? []).toHaveLength(1);
    expect(markdown).not.toContain("[IMAGE");
    expect(markdown).not.toContain("sha256:");
    expect(markdown).not.toContain("未分类原文");
    expect(body / sourceLines).toBeLessThanOrEqual(12);
  });

  it("does not let bookkeeping grow linearly with declared interfaces and fields", async () => {
    const routes = ["/accounts", "/orders", "/products", "/reports", "/settings",
      "/users", "/roles", "/logs", "/tasks", "/files"];
    const prd = parsePrd(routes.map((route, index) => `## ${index % 2 ? "POST" : "GET"} ${route}
### 请求参数
| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | string | 是 | 主键 |
### 响应参数
| 参数 | 类型 | 必返 | 说明 |
|---|---|---|---|
| id | string | 是 | 主键 |
| name | string | 必返 | 名称 |`).join("\n\n"));
    const contract = buildContract({ project: "多页面后台", prd });
    const { coverage } = buildCoverage({ contract, prd });
    const markdown = renderContractMd({ contract, coverage });
    const directory = await mkdtemp(path.join(os.tmpdir(), "budget-"));
    try {
      const queue = await getReviewQueue({ frontend: contract, stateDirectory: directory });
      expect(contract.endpoints).toHaveLength(routes.length);
      expect(markdown.match(/^### EP-\d{3}/gm) ?? []).toHaveLength(routes.length);
      // Declared fields are not decisions; only an unresolved interface boundary is.
      expect(queue.pending).toBe(0);
      expect(coverage.summary.pending).toBe(0);
      // ~1040 chars per interface today: each block carries a fixed header, evidence and examples.
      expect(markdown.length / routes.length).toBeLessThanOrEqual(1100);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
