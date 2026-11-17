import { z } from "zod";
import { contractSchema, type Contract } from "@req2spec/schema";
import { digest, flatten, stable, type DiffItem, type DiffResult } from "@req2spec/diff-engine";

export const metricsSchema = z.strictObject({
  recall: z.number().min(0).max(1), precision: z.number().min(0).max(1),
  hallucinations: z.number().int().nonnegative(), p0Misses: z.number().int().nonnegative(),
  truePositives: z.number().int().nonnegative(), predicted: z.number().int().nonnegative(), expected: z.number().int().nonnegative(),
});
export type Metrics = z.infer<typeof metricsSchema>;
function facts(contract: Contract) {
  const result = new Map<string, string>();
  for (const endpoint of contract.endpoints) {
    const route = `${endpoint.method} ${endpoint.path}`;
    result.set(route, stable({ method: endpoint.method, path: endpoint.path }));
    for (const direction of ["request", "response"] as const) for (const node of flatten(endpoint, direction)) {
      result.set(`${route}:${direction}:${node.path}`, stable({
        type: node.field.type, required: node.field.required, nullable: node.field.nullable,
        enum: [...node.field.enum].map(stable).sort(),
      }));
    }
  }
  return result;
}
export const p0Key = (item: DiffItem) => stable({
  type: item.type, frontend: item.endpoint.frontend ? { method: item.endpoint.frontend.method, path: item.endpoint.frontend.path } : null,
  backend: item.endpoint.backend ? { method: item.endpoint.backend.method, path: item.endpoint.backend.path } : null,
  direction: item.direction, frontendPath: item.frontend?.path, backendPath: item.backend?.path, facts: item.facts,
});
export function evaluate(actual: Contract, expected: Contract, actualDiff: DiffResult, expectedDiff: DiffResult): Metrics {
  const front = contractSchema.parse(actual), gold = contractSchema.parse(expected);
  if (front.meta.project !== gold.meta.project || front.meta.side !== gold.meta.side) throw new Error("Evaluation project/side mismatch");
  const predicted = facts(front), truth = facts(gold);
  const truePositives = [...predicted].filter(([key, value]) => truth.get(key) === value).length;
  const confirmed = (diff: DiffResult) => new Set(diff.differences.filter(item => item.severity === "P0" && !item.needsHumanConfirm).map(p0Key));
  const emitted = confirmed(actualDiff), expectedP0 = confirmed(expectedDiff);
  return metricsSchema.parse({
    recall: truth.size ? truePositives / truth.size : 1,
    precision: predicted.size ? truePositives / predicted.size : truth.size ? 0 : 1,
    hallucinations: [...predicted.keys()].filter(key => !truth.has(key)).length,
    p0Misses: [...expectedP0].filter(key => !emitted.has(key)).length,
    truePositives, predicted: predicted.size, expected: truth.size,
  });
}
export function aggregate(metrics: Metrics[]): Metrics {
  if (!metrics.length) throw new Error("Evaluation requires at least one case");
  const total = metrics.reduce((sum, value) => ({
    truePositives: sum.truePositives + value.truePositives, predicted: sum.predicted + value.predicted,
    expected: sum.expected + value.expected, hallucinations: sum.hallucinations + value.hallucinations,
    p0Misses: sum.p0Misses + value.p0Misses,
  }), { truePositives: 0, predicted: 0, expected: 0, hallucinations: 0, p0Misses: 0 });
  return metricsSchema.parse({ ...total, recall: total.expected ? total.truePositives / total.expected : 1,
    precision: total.predicted ? total.truePositives / total.predicted : total.expected ? 0 : 1 });
}
export function regressions(actual: Metrics, baseline: Metrics): string[] {
  const now = metricsSchema.parse(actual), old = metricsSchema.parse(baseline);
  const failures = [];
  if (now.recall < old.recall) failures.push("recall");
  if (now.precision < old.precision) failures.push("precision");
  if (now.hallucinations > old.hallucinations) failures.push("hallucinations");
  if (now.p0Misses > old.p0Misses || now.p0Misses > 0) failures.push("p0Misses");
  return failures;
}
export const evaluationBaselineSchema = z.strictObject({
  evaluationVersion: z.literal("0.1"), datasetHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  approvedBy: z.string().trim().min(1), approvedAt: z.iso.datetime({ offset: true }),
  cases: z.record(z.string().min(1), metricsSchema), aggregate: metricsSchema,
});
export const evaluationHash = (dataset: unknown) => digest(dataset);

export const frontendMetricsSchema = metricsSchema.omit({ p0Misses: true }).extend({
  factErrors: z.number().int().nonnegative(),
});
export type FrontendMetrics = z.infer<typeof frontendMetricsSchema>;
export function evaluateFrontend(actual: Contract, expected: Contract): FrontendMetrics {
  const front = contractSchema.parse(actual), gold = contractSchema.parse(expected);
  if (front.meta.side !== "frontend" || gold.meta.side !== "frontend" || front.meta.project !== gold.meta.project) {
    throw new Error("Frontend evaluation project/side mismatch");
  }
  const predicted = facts(front), truth = facts(gold);
  const truePositives = [...predicted].filter(([key, value]) => truth.get(key) === value).length;
  return frontendMetricsSchema.parse({
    recall: truth.size ? truePositives / truth.size : 1,
    precision: predicted.size ? truePositives / predicted.size : truth.size ? 0 : 1,
    hallucinations: [...predicted.keys()].filter(key => !truth.has(key)).length,
    factErrors: [...predicted].filter(([key, value]) => truth.has(key) && truth.get(key) !== value).length,
    truePositives, predicted: predicted.size, expected: truth.size,
  });
}
export function aggregateFrontend(metrics: FrontendMetrics[]): FrontendMetrics {
  if (!metrics.length) throw new Error("Frontend evaluation requires at least one case");
  const total = metrics.map(value => frontendMetricsSchema.parse(value)).reduce((sum, value) => ({
    truePositives: sum.truePositives + value.truePositives, predicted: sum.predicted + value.predicted,
    expected: sum.expected + value.expected, hallucinations: sum.hallucinations + value.hallucinations,
    factErrors: sum.factErrors + value.factErrors,
  }), { truePositives: 0, predicted: 0, expected: 0, hallucinations: 0, factErrors: 0 });
  return frontendMetricsSchema.parse({ ...total, recall: total.expected ? total.truePositives / total.expected : 1,
    precision: total.predicted ? total.truePositives / total.predicted : total.expected ? 0 : 1 });
}
export function frontendRegressions(actual: FrontendMetrics, baseline: FrontendMetrics): string[] {
  const now = frontendMetricsSchema.parse(actual), old = frontendMetricsSchema.parse(baseline);
  const failures: string[] = [];
  if (now.recall < old.recall) failures.push("recall");
  if (now.precision < old.precision) failures.push("precision");
  if (now.hallucinations > old.hallucinations) failures.push("hallucinations");
  if (now.factErrors > old.factErrors) failures.push("factErrors");
  return failures;
}
export const frontendEvaluationBaselineSchema = z.strictObject({
  evaluationVersion: z.literal("frontend-0.1"), datasetHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  approvedBy: z.string().trim().min(1), approvedAt: z.iso.datetime({ offset: true }),
  cases: z.record(z.string().min(1), frontendMetricsSchema), aggregate: frontendMetricsSchema,
});
