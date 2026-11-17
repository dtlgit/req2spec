import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { contractSchema } from "../packages/contract-schema/dist/index.js";
import { aggregateFrontend, evaluateFrontend, frontendEvaluationBaselineSchema, evaluationHash, frontendRegressions, runPipeline } from "../packages/workflow-core/dist/index.js";

const root = path.resolve(import.meta.dirname, "../golden");
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
const reportOnly = process.argv.slice(2).length === 1 && process.argv[2] === "--report";
if (process.argv.length > 2 && !reportOnly) throw new Error("Only --report is supported");
const baselineFile = path.join(root, "metrics.frontend.baseline.json");
const baseline = reportOnly ? undefined : frontendEvaluationBaselineSchema.parse(JSON.parse(await readFile(baselineFile, "utf8").catch(error => {
  if (error.code === "ENOENT") throw new Error("An independently human-approved metrics.frontend.baseline.json is required; legacy comparison baselines are not migrated automatically");
  throw error;
})));
if (manifest.cases.length !== 3 || baseline && Object.keys(baseline.cases).sort().join() !== manifest.cases.map(entry => entry.id).sort().join()) {
  throw new Error("Golden case set and approved baseline must match exactly");
}
const temporary = await mkdtemp(path.join(tmpdir(), "interface-golden-"));
const results = {}, dataset = [];
try {
  for (const entry of manifest.cases) {
    if (!entry.directory || !entry.approvedBy || !entry.approvedAt) throw new Error(`${entry.id}: missing real sources/human review`);
    const folder = path.resolve(root, entry.directory);
    const relative = path.relative(root, folder);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Golden directory escapes root");
    const expected = contractSchema.parse(JSON.parse(await readFile(path.join(folder, "contract.expected.json"), "utf8")));
    const businessText = await readFile(path.join(folder, "business-analysis.json"), "utf8").catch(error => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    const businessAnalysis = businessText === undefined ? undefined : JSON.parse(businessText);
    const run = await runPipeline({ project: entry.project, prd: { path: path.join(folder, "prd.md") },
      ...(expected.meta.demoHash ? { demo: { path: path.join(folder, "demo") } } : {}),
      ...(businessAnalysis ? { businessAnalysis } : {}),
      generatedAt: expected.meta.generatedAt, conventions: expected.conventions, offline: true,
      stateDirectory: path.join(temporary, entry.id) });
    results[entry.id] = evaluateFrontend(run.frontend, expected);
    dataset.push({ id: entry.id, expected, businessAnalysis: businessAnalysis ?? null,
      approvedBy: entry.approvedBy, approvedAt: entry.approvedAt, sources: run.reviewContext.frontend.meta });
    if (!run.withinFiveMinutes) throw new Error(`${entry.id}: performance gate exceeded`);
  }
  if (baseline && evaluationHash(dataset) !== baseline.datasetHash) throw new Error("Golden dataset changed; an explicitly human-approved baseline is required");
  const failures = [];
  if (baseline) for (const [id, result] of Object.entries(results)) for (const metric of frontendRegressions(result, baseline.cases[id])) failures.push(`${id}: ${metric} regressed`);
  const total = aggregateFrontend(Object.values(results));
  if (baseline) for (const metric of frontendRegressions(total, baseline.aggregate)) failures.push(`aggregate: ${metric} regressed`);
  console.log(JSON.stringify({ evaluationVersion: "frontend-0.1", datasetHash: evaluationHash(dataset), cases: results,
    aggregate: total, scope: "Exact endpoint/field facts only; not measured interaction semantics or overall business accuracy" }, null, 2));
  if (failures.length) throw new Error(failures.join("\n"));
} finally {
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(tmpdir()) || !path.basename(resolved).startsWith("interface-golden-")) throw new Error("Unsafe temporary cleanup");
  await rm(resolved, { recursive: true, force: true });
}
