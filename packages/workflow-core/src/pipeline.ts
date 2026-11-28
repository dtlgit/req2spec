import path from "node:path";
import { access, readdir, rm } from "node:fs/promises";
import { z } from "zod";
import { AnalysisError, businessAnalysisSchema, demoAnalysisSchema, offlineMode, prdAnalysisSchema, readDemoFiles, withOffline } from "@req2spec/analysis-core";
import { contractSchema, contractStructureSchema } from "@req2spec/schema";
import { analyzePrdSnapshot, readPrdSnapshot, prdInputSchema } from "@req2spec/prd-parser";
import { analyzeDemoSnapshot } from "@req2spec/demo-parser";
import { analysisQualitySchema, apiInventorySchema, buildAnalysisQuality, buildContract, buildCoverage, buildFieldAudit, coverageSchema, fieldAuditSchema, renderContractMd } from "@req2spec/contract-builder";
import { checkBudget } from "@req2spec/diff-engine";
import { applyReviews, reviewContextSchema, reviewQueueSchema } from "./review.js";
import { ContentCache, readState } from "./store.js";
import { ANALYSIS_DIRECTORY, DEFAULT_OUTPUT_DIRECTORY, outputLayout, outputManifestSchema, outputPathsSchema, publicationSchema } from "./layout.js";

// MCP requires an object root; mirror this runtime refinement in the emitted JSON Schema.
export const pipelineInputSchema = z.strictObject({
  project: z.string().trim().min(1).max(4096).describe("Project name, combined with feature as the single project-feature output folder. Reuse the original name when updating."),
  feature: z.string().trim().min(1).max(4096).optional().describe("Feature name for the combined project-feature folder and final filenames. Reuse the original name. Existing-target calls can recover it from latest.json; otherwise defaults to project."),
  prd: prdInputSchema.optional().describe("Legacy name for unified requirements; provide exactly one of prd or requirements."),
  requirements: prdInputSchema.optional().describe("Text, Markdown, DOCX, XLSX or multiple sources; provide exactly one of requirements or prd."),
  demo: z.strictObject({ path: z.string().min(1) }).optional().describe("Optional implementation evidence. Without Demo, generate a requirements-driven design draft with no claimed code usages."),
  conventions: contractStructureSchema.shape.conventions.optional(),
  businessAnalysis: businessAnalysisSchema.optional(),
  generatedAt: z.iso.datetime({ offset: true }).default("1970-01-01T00:00:00Z"),
  outputDirectory: z.string().min(1).default(DEFAULT_OUTPUT_DIRECTORY).describe("Parent root containing combined project-feature folders. Reuse outputs.outputRootDirectory, NOT outputs.outputDirectory or featureDirectory. Prefer an absolute path."),
  existingFeatureDirectory: z.string().min(1).optional().describe("For updates, pass the original outputs.featureDirectory. Requires an existing tool manifest, binds the original project/feature and derives the parent root, overriding outputDirectory. Never creates a different feature folder."),
  stateDirectory: z.string().min(1).optional(),
  offline: z.boolean().default(true),
  qualityMode: z.enum(["draft", "strict"]).default("draft").describe("draft saves explicit unresolved issues; strict refuses publication unless verifiable quality checks pass. Neither mode guarantees business accuracy."),
}).refine(input => Boolean(input.prd) !== Boolean(input.requirements), {
  message: "Provide exactly one of requirements or prd", path: ["requirements"],
}).meta({ oneOf: [
  { properties: { requirements: {} }, required: ["requirements"] },
  { properties: { prd: {} }, required: ["prd"] },
] });
export const pipelineResultSchema = z.strictObject({
  project: z.string(), feature: z.string(), frontend: contractStructureSchema,
  document1: z.string(), review: reviewQueueSchema, reviewContext: reviewContextSchema.omit({ backend: true, diff: true }),
  cache: z.strictObject({ hits: z.array(z.string()), misses: z.array(z.string()) }),
  timings: z.strictObject({
    parse: z.number().nonnegative().describe("Milliseconds reading and analyzing requirements plus Demo"),
    build: z.number().nonnegative().describe("Milliseconds building the contract"),
    render: z.number().nonnegative().describe("Milliseconds rendering the Markdown document"),
  }).describe("Per-stage milliseconds for uncached work; a cached stage is near zero, so a slow run shows where the time went"),
  durationMs: z.number().nonnegative(), withinFiveMinutes: z.boolean(), offline: z.boolean(),
  outputs: outputPathsSchema.optional(),
  publication: publicationSchema.optional(),
  apiInventory: apiInventorySchema,
  coverage: coverageSchema,
  fieldAudit: fieldAuditSchema,
  quality: analysisQualitySchema,
});
export type PipelineResult = z.infer<typeof pipelineResultSchema>;
export async function resolvePipelineInput(input: unknown) {
  checkBudget(input);
  const parsed = pipelineInputSchema.parse(input);
  if (parsed.existingFeatureDirectory) {
    const directory = path.resolve(parsed.existingFeatureDirectory);
    const saved = await readState(path.join(directory, ANALYSIS_DIRECTORY, "latest.json"));
    const manifest = outputManifestSchema.safeParse(saved);
    if (!manifest.success) throw new AnalysisError("INVALID_INPUT", "existingFeatureDirectory requires an existing feature's 分析文件/latest.json; no new output will be created");
    const feature = parsed.feature ?? manifest.data.feature;
    const root = path.dirname(directory);
    if (manifest.data.project !== parsed.project || manifest.data.feature !== feature ||
      path.relative(outputLayout(parsed.project, root, undefined, feature).featureDirectory, directory) !== "") {
      throw new AnalysisError("INVALID_INPUT", "Update target project, feature or directory mismatch; expected a single project-feature folder. Legacy nested folders are not migrated automatically; reuse publication.updateTarget from the current layout");
    }
    return { ...parsed, feature, outputDirectory: root, existingFeatureDirectory: directory };
  }
  const nested = await readState(path.join(path.resolve(parsed.outputDirectory), ANALYSIS_DIRECTORY, "latest.json"));
  if (outputManifestSchema.safeParse(nested).success) {
    throw new AnalysisError("INVALID_INPUT", "outputDirectory points to an existing feature folder, not the parent root; pass it as existingFeatureDirectory or reuse outputs.outputRootDirectory");
  }
  return parsed;
}
async function exists(directory: string) {
  try { await access(directory); return true; } catch { return false; }
}

// A rejected run leaves nothing but its own parse cache, so the folder and its parent must go too.
async function discardUnpublishedRun(directory: string) {
  const entries = await readdir(directory, { recursive: true }).catch(() => undefined);
  if (!entries) return;
  const prefix = path.join(ANALYSIS_DIRECTORY, "state").toLowerCase();
  const foreign = entries.some(entry => {
    const name = entry.toLowerCase();
    return !prefix.startsWith(name) && !name.startsWith(prefix);
  });
  if (foreign) return;
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}

export async function runPipeline(input: unknown): Promise<PipelineResult> {
  const parsed = await resolvePipelineInput(input);
  const feature = parsed.feature ?? parsed.project;
  const layout = outputLayout(parsed.project, parsed.outputDirectory, parsed.stateDirectory, feature);
  const { stateDirectory } = layout;
  const freshFeature = !(await exists(layout.featureDirectory));
  const freshRoot = !(await exists(layout.outputRootDirectory));
  try {
    return await runStages();
  } catch (error) {
    if (freshFeature) {
      await discardUnpublishedRun(layout.featureDirectory);
      if (freshRoot && (await exists(layout.outputRootDirectory))
        && (await readdir(layout.outputRootDirectory).catch(() => ["keep"])).length === 0) {
        await rm(layout.outputRootDirectory, { recursive: true, force: true }).catch(() => {});
      }
    }
    throw error;
  }
  async function runStages(): Promise<PipelineResult> {
  return withOffline(parsed.offline, async () => {
    const start = performance.now();
    const cache = new ContentCache(stateDirectory);
    const prdSource = await readPrdSnapshot(parsed.requirements ?? parsed.prd!);
    const prd = await cache.get("prd", { hash: prdSource.hash, files: prdSource.documents.map(document => document.fileName) },
      prdAnalysisSchema, () => analyzePrdSnapshot(prdSource));
    let demo: z.infer<typeof demoAnalysisSchema> | undefined;
    if (parsed.demo) {
      const demoSource = await readDemoFiles(parsed.demo.path, [path.resolve(parsed.outputDirectory), layout.outputDirectory, stateDirectory]);
      demo = await cache.get("demo", { hash: demoSource.hash, inventory: demoSource.inventory }, demoAnalysisSchema, () => analyzeDemoSnapshot(demoSource));
    }
    const parsedAt = performance.now();
    const buildInput = { project: parsed.project, prd, demo, generatedAt: parsed.generatedAt,
      ...(parsed.conventions ? { conventions: parsed.conventions } : {}),
      ...(parsed.businessAnalysis ? { businessAnalysis: parsed.businessAnalysis } : {}) };
    const frontend = await cache.get("frontend", buildInput, contractSchema, () => buildContract(buildInput));
    const builtAt = performance.now();
    const reviewContext = { frontend, stateDirectory };
    const reviewed = await applyReviews(reviewContext);
    const { coverage, apiInventory } = buildCoverage({ contract: reviewed.frontend, prd, demo, businessAnalysis: parsed.businessAnalysis });
    const fieldAudit = buildFieldAudit(reviewed.frontend);
    const quality = buildAnalysisQuality({ contract: reviewed.frontend, prd, demo, coverage });
    const sourcePaths = {
      ...(parsed.demo ? { demoRoot: path.resolve(parsed.demo.path) } : {}),
      ...(prdSource.documents.length === 1 && prdSource.documents[0]!.inputPath ? { prdFile: prdSource.documents[0]!.inputPath } : {}),
      requirementFiles: Object.fromEntries(prdSource.documents.flatMap(document => document.inputPath ? [[document.fileName, document.inputPath]] : [])),
    };
    const renderStart = performance.now();
    const document1 = await cache.get("document1", { contract: reviewed.frontend, sourcePaths, feature, coverage, apiInventory, quality }, z.string(),
      () => renderContractMd({ contract: reviewed.frontend, sourcePaths, feature, coverage, apiInventory, quality }));
    const durationMs = Math.round(performance.now() - start);
    return pipelineResultSchema.parse({
      project: parsed.project, feature, frontend: reviewed.frontend, document1,
      review: reviewed.queue, reviewContext, cache: { hits: cache.hits, misses: cache.misses },
      timings: { parse: Math.round(parsedAt - start), build: Math.round(builtAt - parsedAt), render: Math.round(performance.now() - renderStart) },
      coverage, apiInventory, fieldAudit, quality,
      durationMs, withinFiveMinutes: durationMs <= 300_000, offline: offlineMode(),
    });
  });
  }
}
