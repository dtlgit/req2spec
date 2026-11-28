import path from "node:path";
import { z } from "zod";
import { digest } from "@req2spec/diff-engine";

export const ANALYSIS_DIRECTORY = "分析文件";
// Kept for callers that need to identify the previous output layout.
export const FINAL_DIRECTORY = "最终产物";
export const DEFAULT_OUTPUT_DIRECTORY = "req2spec-output";
// Reusable analysis files stay directly in 分析文件; everything else is state or immutable history.
export const ANALYSIS_FILES = ["frontend.contract.json", "api-inventory.json", "coverage.json",
  "field-audit.json", "analysis-quality.json"] as const;
export const STATE_FILES = ["review-context.json", "review-queue.json", "run.json"] as const;

export function featureFolder(project: string) {
  const normalized = project.normalize("NFC").toLowerCase();
  let name = Array.from(normalized.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")).slice(0, 64).join("").replace(/[. ]+$/, "");
  if (!name || name === "." || name === "..") name = "feature";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `feature-${name}`;
  // Preserve readable names; add identity only when filesystem normalization changes them.
  return name === project ? name : `${name}-${digest(project).slice(7, 19)}`;
}

export function projectFeatureFolder(project: string, feature: string) {
  const name = featureFolder(`${project}-${feature}`);
  // A separator inside either component makes the joined name ambiguous.
  return project.includes("-") || feature.includes("-") ? `${name}-${digest([project, feature]).slice(7, 19)}` : name;
}

export function outputLayout(project: string, outputDirectory = DEFAULT_OUTPUT_DIRECTORY, stateDirectory?: string, feature = project) {
  const outputRootDirectory = path.resolve(outputDirectory);
  const directory = path.join(outputRootDirectory, projectFeatureFolder(project, feature));
  const analysisDirectory = path.join(directory, ANALYSIS_DIRECTORY);
  return { outputRootDirectory, projectDirectory: directory, featureDirectory: directory, outputDirectory: directory,
    analysisDirectory, finalDirectory: directory,
    stateDirectory: path.resolve(stateDirectory ?? path.join(analysisDirectory, "state")) };
}

export const outputPathsSchema = z.strictObject({
  outputRootDirectory: z.string().describe("Absolute parent root for the next run's outputDirectory input, not the feature folder."),
  projectDirectory: z.string().describe("Compatibility alias of featureDirectory; there is no separate project parent folder."),
  featureDirectory: z.string().describe("Absolute combined project-feature folder directly under outputRootDirectory."),
  outputDirectory: z.string().describe("Compatibility alias of featureDirectory. Do NOT pass this as the next run's outputDirectory input."),
  analysisDirectory: z.string(),
  finalDirectory: z.string().describe("Compatibility alias of featureDirectory; documents are saved directly in the feature folder."),
  stateDirectory: z.string(), runDirectory: z.string(), latestFile: z.string(),
  document1File: z.string().describe("Authoritative current document 1. Read and refine this file in place; never create a separate final copy."),
  qualityFile: z.string().optional().describe("Verifiable quality issues in 分析文件/analysis-quality.json; not measured business accuracy."),
  fieldAuditFile: z.string().optional(),
  apiInventoryFile: z.string().optional().describe("Structured API inventory in 分析文件; includes PRD-only APIs and unresolved interaction candidates."),
  coverageFile: z.string().optional().describe("Source inventory and item-by-item coverage audit in 分析文件. Known-item accounting is not a proof of full semantic understanding."),
  analysisFiles: z.array(z.string()).describe("Reusable files kept in 分析文件 root: contract, inventory, coverage, field audit and quality audit. Read these when updating instead of re-deriving."),
  reviewContextFile: z.string().describe("Human review context in 分析文件/state; pass it to the review command."),
  reviewQueueFile: z.string().describe("Human review queue in 分析文件/state; confirmations persist in the same state directory."),
  runFile: z.string().describe("Last run metadata in 分析文件/state; cache hits/misses, duration and offline mode."),
});

export const outputManifestSchema = z.strictObject({
  project: z.string(), feature: z.string(), revision: z.string(), runDirectory: z.string(), files: z.array(z.string()),
});
export const publicationSchema = z.strictObject({
  document1: z.strictObject({ file: z.string(), status: z.enum(["created", "updated", "unchanged"]) }),
  removedLegacyFiles: z.array(z.string()).optional().describe("Previously generated files removed because this run no longer publishes them; manifest-tracked only, immutable history and user files are preserved."),
  updateTarget: z.strictObject({
    project: z.string(), feature: z.string(), outputDirectory: z.string(),
    existingFeatureDirectory: z.string(), stateDirectory: z.string(),
  }).describe("Reuse these exact arguments with the current requirements and optional Demo to update the original document on the next run."),
});
