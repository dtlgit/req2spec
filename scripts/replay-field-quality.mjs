import { performance } from "node:perf_hooks";
import { ArtifactStore, readAnalysis } from "../packages/mcp-server/dist/tools/artifacts.js";
import { buildContract, buildCoverage, buildFieldAudit } from "../packages/contract-builder/dist/index.js";

const [directory, prdRef, demoRef, frontendRef] = process.argv.slice(2);
if (!directory || !prdRef || !demoRef || !frontendRef) {
  throw new Error("Usage: node scripts/replay-field-quality.mjs <artifactDirectory> <prdRef> <demoRef> <frontendRef>");
}
const store = new ArtifactStore(directory);
const prd = (await store.get(prdRef, ["prd"])).value.analysis;
const demo = (await store.get(demoRef, ["demo"])).value.analysis;
const stored = (await store.get(frontendRef, ["contract"])).value;
const previous = stored.contract;
const input = { project: previous.meta.project, prd, demo, conventions: previous.conventions,
  generatedAt: previous.meta.generatedAt, businessAnalysis: previous.extensions?.["x-business-analysis"] };
if (previous.meta.prdHash !== prd.hash || previous.meta.demoHash !== demo.hash) {
  throw new Error("Replay sources do not match the stored frontend");
}
const durations = [];
let contract, coverage, apiInventory;
for (let run = 0; run < 5; run++) {
  const start = performance.now();
  contract = buildContract(input);
  ({ coverage, apiInventory } = buildCoverage({ contract, prd, demo }));
  durations.push(Math.round(performance.now() - start));
}
const retrieval = [];
for (let run = 0; run < 5; run++) {
  const start = performance.now();
  await readAnalysis(store, { ref: prdRef, view: "sources", limit: 12000 });
  retrieval.push(Math.round(performance.now() - start));
}
const apiRequirements = (input.businessAnalysis?.requirements ?? []).filter(item => item.disposition === "api");
const linked = (model, id) => model.endpoints.filter(endpoint =>
  endpoint.extensions?.["x-source-keys"]?.includes(`business:${id}`));
console.log(JSON.stringify({
  writes: false,
  previousEndpoints: previous.endpoints.length, replayEndpoints: contract.endpoints.length,
  previousInventory: stored.apiInventory?.length, replayInventory: apiInventory.length,
  buildAndCoverageMs: durations, medianBuildAndCoverageMs: [...durations].sort((a, b) => a - b)[2],
  sourceFirstPageMs: retrieval,
  previousPendingFields: stored.coverage?.items.filter(item => item.kind === "field" && item.status === "pending").length,
  pendingFields: coverage.items.filter(item => item.kind === "field" && item.status === "pending").length,
  audit: buildFieldAudit(contract).summary,
  requirements: apiRequirements.map(requirement => ({
    id: requirement.id, name: requirement.name,
    previousEndpoints: linked(previous, requirement.id).length,
    replayEndpoints: linked(contract, requirement.id).length,
    responseRoots: linked(contract, requirement.id).map(endpoint => endpoint.response.fields.map(field => field.name)),
  })),
  boundary: "Same persisted inputs replayed in memory. Runtime is not total Agent latency or a semantic recall/precision measurement.",
}, null, 2));
