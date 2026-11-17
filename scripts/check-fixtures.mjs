import { readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { contractSchema } from "../packages/contract-schema/dist/index.js";
import { allFields, hashDemo, sha256, verifyEvidence } from "./fixture-utils.mjs";

const root = fileURLToPath(new URL("../fixtures/reference/", import.meta.url));
const updateHashes = process.argv.includes("--update-hashes");
const cases = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory());
for (const entry of cases) {
  const folder = path.join(root, entry.name);
  const expected = path.join(folder, "contract.expected.json");
  const contract = JSON.parse(await readFile(expected, "utf8"));
  const hashes = {
    prdHash: sha256(await readFile(path.join(folder, "prd.md"))),
    demoHash: await hashDemo(path.join(folder, "demo")),
  };
  if (updateHashes) {
    Object.assign(contract.meta, hashes);
    await writeFile(expected, `${JSON.stringify(contract, null, 2)}\n`);
  }
  contractSchema.parse(contract);
  for (const [key, value] of Object.entries(hashes)) {
    if (contract.meta[key] !== value) throw new Error(`${entry.name}: ${key} does not match source bytes`);
  }
  for (const endpoint of contract.endpoints) {
    for (const evidence of endpoint.evidence) await verifyEvidence(folder, evidence);
    for (const field of allFields([...endpoint.request.fields, ...endpoint.response.fields])) {
      await verifyEvidence(folder, field.evidence);
    }
    for (const usage of endpoint.usage) {
      await verifyEvidence(folder, { type: "demo", file: usage.component, loc: usage.loc });
    }
  }
  console.log(`PASS reference fixture ${entry.name}: schema, hashes, evidence and usage`);
}
if (cases.length !== 3) throw new Error("Expected exactly three reference fixtures");
console.log("Reference fixtures are synthetic and do NOT satisfy historical golden approval.");
