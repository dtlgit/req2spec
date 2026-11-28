import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { buildContract, renderContractMd } from "../packages/contract-builder/src/index.js";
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

describe("unified input ui model", () => {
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
});
