import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contractSchema } from "@req2spec/schema";
import { diffContracts, renderDiffMd, confirmMapping, readMappings } from "@req2spec/diff-engine";
import { scenarios } from "../fixtures/stage-4/cases.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mappingDirectory = await mkdtemp(path.join(os.tmpdir(), "stage-4-examples-"));
const records = [];
for (const [name, scenario] of Object.entries(scenarios())) {
  const { frontend, backend, embeddings } = scenario;
  contractSchema.parse(frontend);
  contractSchema.parse(backend);
  const input = { frontend, backend, mappingDirectory, ...(embeddings ? { embeddings } : {}) };
  const diff = await diffContracts(input);
  assert.equal(JSON.stringify(diff), JSON.stringify(await diffContracts(input)));
  const p0 = diff.differences.filter(item => item.severity === "P0" && !item.needsHumanConfirm)
    .map(item => `${item.type}:${item.direction}:${item.frontend?.path}:${item.facts.property}`).sort();
  assert.deepEqual(p0, [...scenario.expectedConfirmedP0].sort(), `${name}: synthetic P0 set changed`);
  const folder = path.join(root, "examples/stage-4", name);
  await mkdir(folder, { recursive: true });
  for (const [file, value] of [["frontend.contract.json", frontend], ["backend.contract.json", backend], ["diff.json", diff]]) {
    await writeFile(path.join(folder, file), `${JSON.stringify(value, null, 2)}\n`);
  }
  if (embeddings) await writeFile(path.join(folder, "embeddings.json"), `${JSON.stringify(embeddings, null, 2)}\n`);
  // Relative evidence keeps this checked-in example reproducible on other machines.
  await writeFile(path.join(folder, "document-2.md"), renderDiffMd({ diff }));
  records.push({ name, confirmedP0: diff.summary.confirmedP0, reviewP0: diff.summary.reviewP0,
    expectedP0: p0, exactSyntheticP0Set: true, repeatBytesEqual: true });
  console.log(`${name}: confirmed P0=${diff.summary.confirmedP0}, review P0=${diff.summary.reviewP0}; synthetic development check only`);
}
const semantic = scenarios().semantic;
const endpoint = { method: "POST", path: "/rewards" };
const input = { frontend: semantic.frontend, backend: semantic.backend, mappingDirectory, embeddings: semantic.embeddings };
await confirmMapping({ frontend: input.frontend, backend: input.backend, mappingDirectory,
  confirmed: true, confirmedBy: "synthetic-example-reviewer",
  reason: "Synthetic exercise: explicitly declare the two labels to have identical business meaning",
  confirmations: [{ kind: "field", frontend: endpoint, backend: endpoint,
    direction: "response", frontendPath: "prize_name", backendPath: "reward_label" }] });
const after = await diffContracts(input);
assert.equal(after.summary.total, 0);
const folder = path.join(root, "examples/stage-4/semantic");
await writeFile(path.join(folder, "confirmed.mapping.json"), `${JSON.stringify((await readMappings(after.project, mappingDirectory)).data, null, 2)}\n`);
await writeFile(path.join(folder, "after-confirmation.diff.json"), `${JSON.stringify(after, null, 2)}\n`);
await writeFile(path.join(folder, "after-confirmation.document-2.md"), renderDiffMd({ diff: after }));
await writeFile(path.join(root, "examples/stage-4/development-check.json"),
  `${JSON.stringify({ kind: "synthetic-development-check-not-business-acceptance", cases: records }, null, 2)}\n`);
