import { describe, expect, it } from "vitest";
import { parsePrd } from "../packages/prd-parser/src/index.js";
import { buildContract } from "../packages/contract-builder/src/index.js";
import { aggregateFrontend, evaluateFrontend, frontendEvaluationBaselineSchema, frontendRegressions } from "../packages/workflow-core/src/index.js";

function expected() {
  return buildContract({ project: "evaluation", prd: parsePrd(`## 查询账户
### 响应参数
| 参数 | 类型 | 必返 | 说明 |
|---|---|---|---|
| success | boolean | 是 | 查询结果 |
| count | int | 是 | 数量 |`) });
}
describe("single-document frontend evaluation", () => {
  it("evaluates exact frontend facts without a backend or diff", () => {
    const contract = expected(), metrics = evaluateFrontend(contract, contract);
    expect(metrics).toMatchObject({ recall: 1, precision: 1, hallucinations: 0, factErrors: 0 });
    expect(metrics.truePositives).toBe(metrics.expected);
    expect(metrics).not.toHaveProperty("p0Misses");
  });
  it("separates missing facts, invented paths and fact mismatches", () => {
    const contract = expected(), actual = structuredClone(contract);
    actual.endpoints[0]!.response.fields[0]!.required = false;
    actual.endpoints[0]!.response.fields[1]!.name = "invented";
    const metrics = evaluateFrontend(actual, contract);
    expect(metrics).toMatchObject({ hallucinations: 1, factErrors: 1, truePositives: 1, expected: 3, predicted: 3 });
    expect(frontendRegressions(metrics, evaluateFrontend(contract, contract)))
      .toEqual(["recall", "precision", "hallucinations", "factErrors"]);
  });
  it("uses count-weighted aggregation and rejects mismatched projects or sides", () => {
    const contract = expected(), missing = structuredClone(contract);
    missing.endpoints[0]!.response.fields = [];
    const total = aggregateFrontend([evaluateFrontend(contract, contract), evaluateFrontend(missing, contract)]);
    expect(total).toMatchObject({ recall: 4 / 6, precision: 1, truePositives: 4, expected: 6, predicted: 4 });
    expect(() => aggregateFrontend([])).toThrow("at least one");
    const other = structuredClone(contract);
    other.meta.project = "different";
    expect(() => evaluateFrontend(other, contract)).toThrow("project/side");
  });
  it("requires a separately approved frontend baseline instead of accepting the old comparison version", () => {
    const metrics = evaluateFrontend(expected(), expected());
    const baseline = { evaluationVersion: "frontend-0.1", datasetHash: `sha256:${"a".repeat(64)}`,
      approvedBy: "test-human", approvedAt: "2026-11-11T10:00:00Z", cases: { sample: metrics }, aggregate: metrics };
    expect(frontendEvaluationBaselineSchema.safeParse(baseline).success).toBe(true);
    expect(frontendEvaluationBaselineSchema.safeParse({ ...baseline, evaluationVersion: "0.1" }).success).toBe(false);
    expect(frontendEvaluationBaselineSchema.safeParse({ ...baseline, approvedBy: "" }).success).toBe(false);
  });
});
