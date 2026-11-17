import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ingestPrd } from "@req2spec/prd-parser";
import { ingestDemo } from "@req2spec/demo-parser";
import { buildContract, renderContractMd } from "@req2spec/contract-builder";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cases = ["case-01-sign", "case-02-list", "case-03-reservation"];
for (const name of cases) {
  const source = path.join(root, "fixtures/reference", name);
  const prd = await ingestPrd({ path: path.join(source, "prd.md") });
  const demo = await ingestDemo({ path: path.join(source, "demo") });
  const contract = buildContract({ project: name, prd, demo, generatedAt: "2026-11-03T12:00:00+08:00" });
  const destination = path.join(root, "examples/stage-2", name);
  await mkdir(destination, { recursive: true });
  await writeFile(path.join(destination, "contract.json"), JSON.stringify(contract, null, 2) + "\n");
  await writeFile(path.join(destination, "frontend-confirmation.md"), renderContractMd({
    contract, sourcePaths: { demoRoot: path.join(source, "demo"), prdFile: path.join(source, "prd.md") },
  }));
  console.log(`${name}: generated ${contract.endpoints.length} traced endpoint proposals (synthetic reference, not historical acceptance)`);
}
