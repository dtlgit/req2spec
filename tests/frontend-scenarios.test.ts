import { describe, expect, it } from "vitest";
import { type BusinessAnalysis, sha256 } from "../packages/analysis-core/src/index.js";
import { analyzeDemoSnapshot } from "../packages/demo-parser/src/index.js";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { buildContract, buildCoverage, renderContractMd } from "../packages/contract-builder/src/index.js";

const prose = `# 账户
## 冻结账户
用户在账户页点击冻结，提交 account_id，成功后展示 success 和明细列表（明细编号）；未登录时提示重新登录。`;
function semantic(demoHash?: string) {
  const prd = parsePrd(prose);
  const scenario = prd.frontendScenarios![0]!;
  const evidence = scenario.evidence;
  const field = (path: string[], direction: "request" | "response", type: "string" | "boolean" | "array" | "object",
    design?: { sourceLabel: string; reason: string }) => ({
    scope: "freeze", path, direction, type, required: true, nullable: false, enum: [], desc: path.join("."),
    role: direction === "request" ? "submit" as const : "display" as const, source: "prd" as const,
    evidence, confidence: 1, usage: [], ...(design ? { design } : {}),
  });
  const businessAnalysis: BusinessAnalysis = {
    prdHash: prd.hash, ...(demoHash ? { demoHash } : {}), requirements: [{
      id: "freeze", name: "冻结账户", operation: "action", disposition: "api",
      reason: "用户操作需要提交账户并显示结果", targets: [scenario.id], evidence: [evidence],
      frontend: { page: "账户页", trigger: "点击冻结", outcome: "展示冻结结果", preconditions: [], failures: ["未登录提示重新登录"] },
      fields: [
        field(["account_id"], "request", "string"), field(["success"], "response", "boolean"),
        field(["details"], "response", "array", { sourceLabel: "明细列表", reason: "设计数组字段" }),
        field(["details", "$item"], "response", "object", { sourceLabel: "明细列表", reason: "设计数组项" }),
        field(["details", "$item", "detailId"], "response", "string", { sourceLabel: "明细编号", reason: "设计明细编号字段" }),
      ],
    }],
  };
  return { prd, businessAnalysis, scenario };
}
describe("requirement-origin frontend scenarios", () => {
  it("keeps an unrecognized prose action pending until evidence-bound interpretation supplies a complete API", () => {
    const { prd, businessAnalysis, scenario } = semantic();
    const extracted = buildContract({ project: "账户", prd });
    expect(extracted.endpoints).toHaveLength(0);
    expect(buildCoverage({ contract: extracted, prd }).coverage.items.find(item => item.id === scenario.id)?.status).toBe("pending");
    const contract = buildContract({ project: "账户", prd, businessAnalysis });
    expect(contract.endpoints).toHaveLength(1);
    const endpoint = contract.endpoints[0]!;
    expect(endpoint.usage).toEqual([]);
    expect(endpoint.extensions?.["x-purpose"]).toContain("账户页 · 点击冻结");
    expect(endpoint.response.fields.some(item => item.name === "details")).toBe(true);
    const coverage = buildCoverage({ contract, prd, businessAnalysis });
    expect(coverage.coverage.items.find(item => item.id === scenario.id)?.endpointIds).toEqual([endpoint.id]);
    const markdown = renderContractMd({ contract, ...coverage });
    expect(markdown).toContain("detailId");
    expect(markdown).toContain("未登录提示重新登录");
    expect(markdown).not.toContain("Demo 源码声明");
  });
  it("does not let an unrelated Demo erase PRD-only interaction and parameters", async () => {
    const source = '<script setup>fetch("/other")</script><template><div>其他功能</div></template>';
    const demo = await analyzeDemoSnapshot({ files: new Map([["Other.vue", source]]), hash: sha256(source) });
    const { prd, businessAnalysis, scenario } = semantic(demo.hash);
    const contract = buildContract({ project: "账户", prd, demo, businessAnalysis });
    expect(contract.endpoints.map(item => item.name)).toContain("冻结账户");
    expect(contract.endpoints.find(item => item.name === "冻结账户")?.usage).toEqual([]);
    expect(buildCoverage({ contract, prd, demo, businessAnalysis }).coverage.items.find(item => item.id === scenario.id)?.status)
      .toBe("attributed");
  });
  it("reuses an existing requirement API from the same scenario instead of creating a duplicate", () => {
    const prd = parsePrd(`## 账户操作
用户点击新增按钮并提交 account_id，展示新增结果。`);
    const scenario = prd.frontendScenarios![0]!;
    const businessAnalysis: BusinessAnalysis = { prdHash: prd.hash, requirements: [{
      id: "add", name: "新增账户", operation: "create", disposition: "api", reason: "同一场景的新增动作",
      evidence: [scenario.evidence], targets: [scenario.id],
      frontend: { page: "账户", trigger: "点击新增", outcome: "展示新增结果", preconditions: [], failures: [] },
      fields: [],
    }] };
    expect(prd.needs).toHaveLength(1);
    const contract = buildContract({ project: "账户", prd, businessAnalysis });
    expect(contract.endpoints).toHaveLength(1);
    expect(contract.endpoints[0]?.extensions?.["x-source-keys"]).toContain("business:add");
  });
  it("rejects frontend-only classification on an explicit API scenario and invalid source references", () => {
    const prd = parsePrd("## 新增账户\n用户点击新增按钮。");
    const scenario = prd.frontendScenarios![0]!;
    const interpretation: BusinessAnalysis = { prdHash: prd.hash, requirements: [{
      id: "hide", name: "新增", disposition: "frontend-only", reason: "仅界面",
      evidence: [scenario.evidence], targets: [scenario.id], fields: [],
    }] };
    expect(() => buildContract({ project: "账户", prd, businessAnalysis: interpretation })).toThrow("cannot suppress");
    const { prd: prosePrd, businessAnalysis } = semantic();
    businessAnalysis.requirements[0]!.evidence = [{ type: "prd", file: "prd.md", loc: "L3", quote: "并不存在的需求" }];
    expect(() => buildContract({ project: "账户", prd: prosePrd, businessAnalysis })).toThrow("referenced lines");
  });
});
