import { z } from "zod";
import { prdAnalysisSchema, demoAnalysisSchema } from "@req2spec/analysis-core";
import { contractStructureSchema } from "@req2spec/schema";
import { ingestPrd, prdInputSchema } from "@req2spec/prd-parser";
import { ingestDemo, demoInputSchema } from "@req2spec/demo-parser";
import { analysisQualitySchema, apiInventorySchema, buildAnalysisQuality, buildCoverage, buildContract, buildFieldAudit, buildInputSchema, coverageSchema, fieldAuditSchema, renderContractMd, renderInputSchema } from "@req2spec/contract-builder";
import { errorBodySchema } from "../errors.js";
import { echo, echoInputSchema, echoOutputSchema } from "./echo.js";
import { fieldGuidance, formatGuidance } from "./guidance.js";
import { runWorkflow, pipelineInputSchema, pipelineResultSchema, getReviewQueue, reviewContextSchema,
  reviewQueueSchema, submitReview, submitReviewSchema } from "@req2spec/workflow-core";

function output<T extends z.ZodType>(name: string, schema: T) {
  return z.object({ [name]: schema.optional(), error: errorBodySchema.optional(), traceId: z.uuid() })
    .refine(value => (value[name] !== undefined) !== (value.error !== undefined));
}
const frontendReviewContext = reviewContextSchema.omit({ backend: true, diff: true });
const frontendSubmitReview = submitReviewSchema.omit({ backend: true, diff: true });
export const toolRegistry = [
  { name: "echo", description: "Check MCP connectivity.", inputSchema: echoInputSchema, outputSchema: echoOutputSchema,
    openWorld: false, execute: echo },
  { name: "ingest_prd", description: "Read unified requirement input of any shape: inline prose, UTF-8 Markdown/text, local DOCX/XLSX, an image transcript or multiple sources via sources[]. Whatever the input provides is analyzed; a missing Demo, field table or path is a stated source limit, not a defect to apologize for. Return normalized text, original Office locations, sections, needs, parameter tables, nested JSON examples, uiModel control groups (shape/containers/options/selections), evidence, unknowns and current hash. Local PNG/JPEG/WebP may be registered as evidence via {image:path} or a .png/.jpg/.webp path: the call returns imageRef plus pixel size and never recognizes content; submit {transcript:{imageRef,hash,text}} with that same image in one call, since images alone are not a requirement source. Office images are not OCRed and formula caches may be stale. Examples do not establish requiredness. Read all source prose too: static extraction is not full business understanding.",
    inputSchema: z.object({ source: prdInputSchema }).strict(), outputSchema: output("prd", prdAnalysisSchema),
    openWorld: true, execute: async (input: unknown) => {
      const { source } = z.strictObject({ source: prdInputSchema }).parse(input);
      return { prd: await ingestPrd(source) };
    } },
  { name: "ingest_demo", description: "Statically analyze local Vue3/HTML source. Return fields, requests, template/HTML events/buttons, current hash, file inventory and original sourceRecords. Use sourceRecords to analyze business functions/branches that static rules missed and to quote semantic supplement evidence. Preserve nested and heterogeneous mock examples. Never execute source. React/TSX remains statically unsupported; Agent analysis is not parser coverage.",
    inputSchema: demoInputSchema, outputSchema: output("demo", demoAnalysisSchema),
    openWorld: false, execute: async (input: unknown) => ({ demo: await ingestDemo(demoInputSchema.parse(input)) }) },
  { name: "build_contract", description: "Return contract PLUS primary apiInventory and source-based coverage. Demo is optional evidence; without it this is a requirements-driven design draft, not a code usage claim. The UI model is carried into extensions['x-ui-model'] with each control group mapped to request/response fields; a homogeneous collection panel is one read plus one submit API, not one API per control. Preserve complete API scope, requirements-only needs, explicit requests and pending interactions. Read all requirements and supplied Demo, then use businessAnalysis for missed business needs and full nested parameters; bind prdHash and include demoHash only when Demo is supplied. Literal names require source evidence; proposed English technical names/structures use fields[].design={sourceLabel,reason} grounded in quoted source concepts. Preserve established naming, prefer camelCase for new JSON designs, keep Chinese in descriptions. Proposed names are explicitly labeled, not blocked because source lacks English names. Include array items, enums, sorting, pagination, summaries, permissions, states and illustrative examples where supported. No invented field usage or published paths. Check coverage; semantic design is not confirmed implementation.",
    inputSchema: buildInputSchema, outputSchema: z.object({ contract: contractStructureSchema.optional(), apiInventory: apiInventorySchema.optional(),
      coverage: coverageSchema.optional(), fieldAudit: fieldAuditSchema.optional(), quality: analysisQualitySchema.optional(),
      error: errorBodySchema.optional(), traceId: z.uuid() })
      .refine(value => value.error !== undefined ? value.contract === undefined && value.apiInventory === undefined && value.coverage === undefined && value.quality === undefined && value.fieldAudit === undefined
        : value.contract !== undefined && value.apiInventory !== undefined && value.coverage !== undefined && value.quality !== undefined && value.fieldAudit !== undefined),
    openWorld: false, execute: async (input: unknown) => {
      const parsed = buildInputSchema.parse(input), contract = buildContract(parsed);
      const coverage = buildCoverage({ contract, prd: parsed.prd, demo: parsed.demo, businessAnalysis: parsed.businessAnalysis });
      return { contract, ...coverage, fieldAudit: buildFieldAudit(contract),
        quality: buildAnalysisQuality({ contract, prd: parsed.prd, demo: parsed.demo, coverage: coverage.coverage }) };
    } },
  { name: "render_contract_md", description: "Return Markdown only; does NOT save files. Use run_pipeline to publish; refinements stay at original outputs.document1File. Preserve the established format: short 文档说明, prominent 接口需求总览, 前端交互与接口映射, then full operation-grouped API details and conditional gaps. Mapping distinguishes evidenced events, usage locations, pending/unlinked needs and frontend-only effects; no invented triggers or confirmed call chains. Retain full per-API parameters, nested objects/array items, constraints, business rules, examples, evidence and usage. English technical keys, Chinese descriptions, separate valid fenced json request/response examples; no HTML entities, line escapes or invented wrappers. Preserve complete heterogeneous source examples. Shorten metadata/repetition/empty sections only, never functional or parameter detail. Proposed design/transport remains explicit.",
    inputSchema: renderInputSchema, outputSchema: output("markdown", z.string()),
    openWorld: false, execute: async (input: unknown) => ({ markdown: renderContractMd(renderInputSchema.parse(input)) }) },
  { name: "run_pipeline", description: "Analyze unified requirements and SAVE exactly ONE complete frontend interface requirements document for backend alignment. Backend input, comparison and mapping are not supported. Accept requirements or legacy prd, optional Demo, and evidence-bound businessAnalysis. Read all normalized sources, review every section/scenario, classify API/frontend-only/pending, and model page, trigger, outcome, failures and full nested request/response fields with dataNeeds. Return inventory, coverage, fieldAudit and quality. qualityMode=draft saves explicit unresolved issues; strict blocks publication unless verifiable checks pass. Checks and confidence scores are not measured business accuracy. Preserve the frozen document format and full API scope, business rules, nested objects, array variants, English technical names and Chinese explanations. Proposals remain explicit and examples never prove requiredness. The feature folder is created before analysis is published; 分析文件/ keeps reusable contract/inventory/coverage/field-audit/quality plus latest.json, review and run metadata in state/, and immutable snapshots in runs/; generated files this run no longer publishes are removed, user files and history preserved. Update original outputs.document1File with publication.updateTarget and existingFeatureDirectory; outputDirectory is the parent root, reuse outputs.outputRootDirectory. Save <feature>前端接口需求说明书.md directly under root/<project>-<feature>/, analysis/history only in 分析文件/. Inspect manual refinements before regeneration; never edit immutable runs/. Old generated comparison files are removed only when updating their tracked current directory. Offline by default; no implicit model call.",
    inputSchema: pipelineInputSchema, outputSchema: output("pipeline", pipelineResultSchema),
    openWorld: true, execute: async (input: unknown) => ({ pipeline: (await runWorkflow({ pipeline: input })).result }) },
  { name: "get_review_queue", description: "List frontend low confidence fields/endpoints with exact baseline and revision for human review. Quality issues are independently checked; confirmations do not imply complete requirements.",
    inputSchema: frontendReviewContext, outputSchema: output("review", reviewQueueSchema),
    openWorld: false, execute: async (input: unknown) => ({ review: await getReviewQueue(frontendReviewContext.parse(input)) }) },
  { name: "submit_review", description: "Persist explicitly human-confirmed frontend decisions bound to baseline/revision. Confirm/reject annotate without hiding quality blockers; correct patches scalar facts while preserving evidence.",
    inputSchema: frontendSubmitReview, outputSchema: output("review", reviewQueueSchema),
    openWorld: false, execute: async (input: unknown) => ({ review: await submitReview(frontendSubmitReview.parse(input)) }) },
] as const;

for (const metadata of toolRegistry as readonly { name: string; description: string }[]) {
  if (["build_contract", "run_pipeline"].includes(metadata.name)) metadata.description += fieldGuidance + " Inspect quality issues too: semantic review, frontend interactions, full fields and source limitations are independently audited; no accuracy guarantee.";
  if (["render_contract_md", "run_pipeline"].includes(metadata.name)) metadata.description += formatGuidance;
}
