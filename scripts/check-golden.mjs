import { readFile } from "node:fs/promises";
import { contractSchema } from "../packages/contract-schema/dist/index.js";
import { allFields, sha256, verifyEvidence } from "./fixture-utils.mjs";
import { readDemoFiles } from "../packages/analysis-core/dist/index.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../golden/", import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
const failures = [];
if (manifest.cases.length !== 3) failures.push("Exactly three real golden cases are required");
for (const entry of manifest.cases) {
  if (!entry.directory || !entry.approvedBy || !entry.approvedAt) {
    failures.push(`${entry.id}: real requirements, expected contract and human approval are required`);
    continue;
  }
  try {
    const folder = path.resolve(root, entry.directory);
    const relative = path.relative(root, folder);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Case must stay inside golden/");
    const contract = contractSchema.parse(JSON.parse(await readFile(path.join(folder, "contract.expected.json"), "utf8")));
    if (contract.meta.side !== "frontend" || contract.meta.project !== entry.project) throw new Error("Project/side mismatch");
    if (contract.meta.prdHash !== sha256(await readFile(path.join(folder, "prd.md")))) throw new Error("PRD hash mismatch");
    if (contract.meta.demoHash && contract.meta.demoHash !== (await readDemoFiles(path.join(folder, "demo"))).hash) throw new Error("Demo hash mismatch");
    for (const endpoint of contract.endpoints) {
      for (const evidence of endpoint.evidence) await verifyEvidence(folder, evidence);
      for (const field of allFields([...endpoint.request.fields, ...endpoint.response.fields])) {
        await verifyEvidence(folder, field.evidence);
      }
      for (const usage of endpoint.usage) {
        await verifyEvidence(folder, { type: "demo", file: usage.component, loc: usage.loc });
      }
    }
  } catch (error) {
    failures.push(`${entry.id}: ${error.message}`);
  }
}
if (failures.length > 0) {
  failures.forEach(message => console.error(`PENDING ${message}`));
  process.exitCode = 1;
} else console.log("PASS: three real golden cases have sources, valid contracts and recorded human approval.");
