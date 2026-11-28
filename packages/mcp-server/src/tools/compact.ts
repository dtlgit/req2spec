import { z } from "zod";
import { AnalysisError } from "@req2spec/analysis-core";
import { buildInputSchema, renderInputSchema } from "@req2spec/contract-builder";
import { pipelineInputSchema, reviewContextSchema, submitReviewSchema } from "@req2spec/workflow-core";
import { errorBodySchema } from "../errors.js";
import { toolRegistry } from "./registry.js";
import { ArtifactStore, artifactRefSchema, readAnalysis, readAnalysisInputSchema, readAnalysisOutputSchema } from "./artifacts.js";
import { fieldGuidance, formatGuidance } from "./guidance.js";

type Tool = {
  name: string; description: string; inputSchema: z.ZodType; outputSchema: z.ZodType;
  openWorld: boolean; execute: (input: unknown) => Promise<Record<string, unknown>>;
};
const summaryOutput = z.object({
  result: z.record(z.string(), z.unknown()).optional(), error: errorBodySchema.optional(), traceId: z.uuid(),
}).refine(value => (value.result !== undefined) !== (value.error !== undefined));
const context = z.strictObject({ frontendRef: artifactRefSchema, stateDirectory: reviewContextSchema.shape.stateDirectory });
const pipelineSchema = z.strictObject({
  ...pipelineInputSchema.shape, requirementsRef: artifactRefSchema.optional(), demoRef: artifactRefSchema.optional(),
}).refine(input => [input.requirements, input.prd, input.requirementsRef].filter(value => value !== undefined).length === 1,
  "Provide exactly one of requirements, prd or requirementsRef")
  .refine(input => !(input.demo && input.demoRef), "Do not combine Demo with its reference")
  .meta({ oneOf: [
    { properties: { requirements: {} }, required: ["requirements"] },
    { properties: { prd: {} }, required: ["prd"] },
    { properties: { requirementsRef: {} }, required: ["requirementsRef"] },
  ] });

export function compactToolRegistry(store: ArtifactStore): Tool[] {
  const full = async (name: string, input: unknown) => {
    const tool = toolRegistry.find(item => item.name === name)!;
    return await tool.execute(input) as Record<string, any>;
  };
  const analysis = async (ref: string, kind: "prd" | "demo") => (await store.get(ref, [kind])).value as any;
  const resolveContext = async ({ frontendRef, ...rest }: z.infer<typeof context>) => ({
    ...rest, frontend: ((await store.get(frontendRef, ["contract"])).value as any).contract,
  });
  const reviewSummary = async (review: any) => ({
    reviewRef: await store.put("review", review), baseline: review.baseline, revision: review.revision,
    pending: review.pending, staleDecisions: review.staleDecisions,
  });
  const overrides: Record<string, Omit<Tool, "name" | "openWorld">> = {
    ingest_prd: {
      description: "Ingest unified requirements and return current hash/ref/counts. Read ALL sources without filtering through read_analysis to nextOffset=null; then review sections and scenarios. Retrieval counts are not semantic coverage.",
      inputSchema: toolRegistry[1].inputSchema, outputSchema: summaryOutput,
      execute: async input => {
        const parsed = toolRegistry[1].inputSchema.parse(input);
        const { prd } = await full("ingest_prd", parsed);
        return { result: { prdRef: await store.put("prd", { analysis: prd, source: parsed.source }), hash: prd.hash,
          sections: prd.sections.length, scenarios: prd.frontendScenarios?.length ?? 0, needs: prd.needs?.length ?? 0,
          images: (prd.imageSources as unknown[] | undefined)?.length ?? 0,
          transcripts: (prd.sourceDocuments as { format?: string }[] | undefined)
            ?.filter(item => item.format === "image-transcript").length ?? 0,
          imageRefs: ((prd.imageSources as { ref: string }[] | undefined) ?? []).map(image => image.ref),
          fields: prd.fields.length, unknowns: prd.unknowns.length,
          ui: { shape: prd.uiModel?.shape ?? "unknown",
            groups: (prd.uiModel?.groups ?? []).map((group: { label: string; control: string }) => `${group.label}(${group.control})`) },
          next: "read_analysis: digest 一次看全貌；再按需读 sources/sections 取逐字证据" } };
      },
    },
    ingest_demo: {
      description: "Ingest optional Vue3/HTML implementation evidence without executing source. Return ref/counts; read original sources and interactions. Demo must never limit unified requirement scope.",
      inputSchema: toolRegistry[2].inputSchema, outputSchema: summaryOutput,
      execute: async input => {
        const parsed = toolRegistry[2].inputSchema.parse(input);
        const { demo } = await full("ingest_demo", parsed);
        return { result: { demoRef: await store.put("demo", { analysis: demo, source: parsed }), hash: demo.hash,
          requests: demo.requests.length, interactions: demo.interactions?.length ?? 0, fields: demo.fields.length,
          sourceRecords: demo.sourceRecords?.length ?? 0, unknowns: demo.unknowns.length,
          next: "read_analysis: sources, interactions, fields" } };
      },
    },
    build_contract: {
      description: "Build complete frontend interface requirements from refs and evidence-bound businessAnalysis. Explicitly review sections/scenarios as API/frontend-only/pending, model page/trigger/outcome/failures and nested fields. Return refs/counts and verifiable quality blockers; inspect quality, inventory, field-audit, endpoints and coverage before publication. Checks do not measure business accuracy." + fieldGuidance,
      inputSchema: buildInputSchema.omit({ prd: true, demo: true }).extend({ prdRef: artifactRefSchema, demoRef: artifactRefSchema.optional() }),
      outputSchema: summaryOutput,
      execute: async input => {
        const { prdRef, demoRef, ...rest } = (overrides.build_contract!.inputSchema as z.ZodType<any>).parse(input);
        const result = await full("build_contract", { ...rest, prd: (await analysis(prdRef, "prd")).analysis,
          ...(demoRef ? { demo: (await analysis(demoRef, "demo")).analysis } : {}) });
        return { result: { frontendRef: await store.put("contract", result), endpoints: result.contract.endpoints.length,
          inventory: result.apiInventory.length, coverage: result.coverage.summary, fieldAudit: result.fieldAudit.summary,
          quality: { status: result.quality.status, ...result.quality.summary },
          blocking: result.quality.issues.filter((issue: { severity: string }) => issue.severity === "blocking").slice(0, 20)
            .map((issue: { code: string; subject: string; message: string }) => ({ code: issue.code, subject: issue.subject, message: issue.message })),
          next: "按 blocking 逐条修复；细节用 read_analysis digest 或 focus 读取，不必通读" } };
      },
    },
    render_contract_md: {
      description: "Render the single complete frontend interface requirements document without publishing. Return document1Ref/length; read document1 in pages. Retain full nested fields, examples and business interactions." + formatGuidance,
      inputSchema: renderInputSchema.omit({ contract: true, coverage: true, apiInventory: true, quality: true }).extend({ frontendRef: artifactRefSchema }),
      outputSchema: summaryOutput,
      execute: async input => {
        const { frontendRef, ...rest } = (overrides.render_contract_md!.inputSchema as z.ZodType<any>).parse(input);
        const stored = (await store.get(frontendRef, ["contract"])).value as any;
        const { contract, apiInventory, coverage, quality } = stored;
        const { markdown } = await full("render_contract_md", { ...rest, contract, apiInventory, coverage, quality });
        return { result: { document1Ref: await store.put("markdown", markdown), chars: markdown.length } };
      },
    },
    run_pipeline: {
      description: toolRegistry.find(tool => tool.name === "run_pipeline")!.description +
        " Compact protocol accepts requirementsRef and optional demoRef. Re-read original input; stale business hashes fail. Return quality summary and refs; read quality details before strict publication.",
      inputSchema: pipelineSchema, outputSchema: summaryOutput,
      execute: async input => {
        const { requirementsRef, demoRef, ...rest } = pipelineSchema.parse(input);
        const original = async (ref: string, kind: "prd" | "demo") => {
          const record = await store.get(ref, [kind]);
          const source = (record.value as any).source;
          if (!source) throw new AnalysisError("INVALID_INPUT", "Reference does not contain an original input");
          return source;
        };
        const { pipeline } = await full("run_pipeline", { ...rest,
          ...(requirementsRef ? { requirements: await original(requirementsRef, "prd") } : {}),
          ...(demoRef ? { demo: await original(demoRef, "demo") } : {}),
        });
        const frontendRef = await store.put("contract", { contract: pipeline.frontend, apiInventory: pipeline.apiInventory,
          coverage: pipeline.coverage, fieldAudit: pipeline.fieldAudit, quality: pipeline.quality });
        const document1Ref = await store.put("markdown", pipeline.document1);
        const result = { project: pipeline.project, feature: pipeline.feature, frontendRef, document1Ref,
          endpoints: pipeline.frontend.endpoints.length, inventory: pipeline.apiInventory.length,
          coverage: pipeline.coverage.summary, fieldAudit: pipeline.fieldAudit.summary,
          quality: { status: pipeline.quality.status, ...pipeline.quality.summary },
          blocking: pipeline.quality.issues.filter((issue: { severity: string }) => issue.severity === "blocking").slice(0, 20)
            .map((issue: { code: string; subject: string; message: string }) => ({ code: issue.code, subject: issue.subject, message: issue.message })),
          review: await reviewSummary(pipeline.review),
          outputs: pipeline.outputs, publication: pipeline.publication, cache: pipeline.cache,
          timings: pipeline.timings, durationMs: pipeline.durationMs };
        const pipelineRef = await store.put("pipeline", { ...result, apiInventory: pipeline.apiInventory,
          coverage: pipeline.coverage, quality: pipeline.quality, review: pipeline.review });
        return { result: { ...result, pipelineRef } };
      },
    },
    get_review_queue: {
      description: "Get human review for frontend fields/endpoints using refs and exact baseline/revision. Read review items; quality checks remain independent.",
      inputSchema: context, outputSchema: summaryOutput,
      execute: async input => {
        const { review } = await full("get_review_queue", await resolveContext(context.parse(input)));
        return { result: await reviewSummary(review) };
      },
    },
    submit_review: {
      description: "Persist only explicitly human-confirmed frontend review decisions against exact baseline/revision. Confirm/reject never hide quality blockers.",
      inputSchema: submitReviewSchema.omit({ frontend: true, backend: true, diff: true }).extend(context.shape),
      outputSchema: summaryOutput,
      execute: async input => {
        const parsed = (overrides.submit_review!.inputSchema as z.ZodType<any>).parse(input);
        const { frontendRef, stateDirectory, ...decisions } = parsed;
        const { review } = await full("submit_review", { ...await resolveContext({ frontendRef, stateDirectory }), ...decisions });
        return { result: await reviewSummary(review) };
      },
    },
  };
  return [...toolRegistry.map(tool => ({ ...tool, ...overrides[tool.name] })), {
    name: "read_analysis", description: "Read by ref. Start with view=digest: one compact skeleton of sources, UI groups, sections, scenarios, needs, fields and blockers, so a small input needs one call instead of five. Then read sources/sections only when verbatim quotes are needed and follow nextOffset to null. Read requirements sources without filters; query is literal ALL-term retrieval, not understanding. Quality checks are not accuracy measurements.",
    inputSchema: readAnalysisInputSchema,
    outputSchema: z.object({ result: readAnalysisOutputSchema.optional(), error: errorBodySchema.optional(), traceId: z.uuid() }),
    openWorld: false, execute: async input => ({ result: await readAnalysis(store, input) }),
  }] as Tool[];
}
