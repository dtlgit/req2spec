import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ingestApiDoc } from "@req2spec/doc-parser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const [name, file] of [["openapi3", "openapi.yaml"], ["swagger2", "swagger.json"], ["showdoc", "showdoc.html"], ["generic", "generic.md"]]) {
  const result = await ingestApiDoc({
    project: `synthetic-${name}`, source: { path: path.join(root, "fixtures/stage-3", file) },
    generatedAt: "2026-11-03T12:00:00+08:00",
  });
  const folder = path.join(root, "examples/stage-3", name);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "contract.json"), JSON.stringify(result.contract, null, 2) + "\n");
  await writeFile(path.join(folder, "audit.json"), JSON.stringify(result.audit, null, 2) + "\n");
  await writeFile(path.join(folder, "audit.md"), result.auditMarkdown);
  console.log(`${name}: ${result.audit.summary.endpoints} endpoints, ${result.audit.tier}; synthetic code reference, not business acceptance`);
}
