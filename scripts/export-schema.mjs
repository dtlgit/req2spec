import { mkdir, writeFile } from "node:fs/promises";
import { exportContractJsonSchema } from "../packages/contract-schema/dist/index.js";
import { exportDiffJsonSchema, exportMappingJsonSchema } from "../packages/diff-engine/dist/index.js";
import { z } from "zod";
import { pipelineInputSchema, pipelineResultSchema, reviewQueueSchema, submitReviewSchema } from "../packages/workflow-core/dist/index.js";
import { businessAnalysisSchema } from "../packages/analysis-core/dist/index.js";
import { analysisQualitySchema, apiInventorySchema, coverageSchema, fieldAuditSchema } from "../packages/contract-builder/dist/index.js";

const directory = new URL("../schemas/", import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL("contract.v0.1.schema.json", directory), `${JSON.stringify(exportContractJsonSchema(), null, 2)}\n`);
console.log("Exported schemas/contract.v0.1.schema.json");
for (const [name, schema] of [["diff.v0.1.schema.json", exportDiffJsonSchema()], ["mapping.v0.1.schema.json", exportMappingJsonSchema()]]) {
  await writeFile(new URL(name, directory), `${JSON.stringify(schema, null, 2)}\n`);
  console.log(`Exported schemas/${name}`);
}
for (const [name, schema] of [["pipeline-input", pipelineInputSchema], ["pipeline-result", pipelineResultSchema],
  ["review-queue", reviewQueueSchema], ["submit-review", submitReviewSchema], ["business-analysis", businessAnalysisSchema],
  ["api-inventory", apiInventorySchema], ["coverage", coverageSchema], ["field-audit", fieldAuditSchema],
  ["analysis-quality", analysisQualitySchema]]) {
  await writeFile(new URL(`${name}.v0.1.schema.json`, directory), `${JSON.stringify(z.toJSONSchema(schema,
    name === "pipeline-input" ? { io: "input" } : undefined), null, 2)}\n`);
  console.log(`Exported schemas/${name}.v0.1.schema.json`);
}
