import path from "node:path";
import { lstat, readFile, unlink } from "node:fs/promises";
import { z } from "zod";
import { createTwoFilesPatch } from "diff";
import { AnalysisError, requireNetwork, withOffline } from "@req2spec/analysis-core";
import { checkBudget, digest, stable } from "@req2spec/diff-engine";
import { atomicWrite, locked, missing, projectFile, readState, safeDirectory } from "./store.js";
import { pipelineInputSchema, resolvePipelineInput, runPipeline, type PipelineResult } from "./pipeline.js";
import { ANALYSIS_DIRECTORY, ANALYSIS_FILES, STATE_FILES, featureFolder, outputLayout, outputManifestSchema } from "./layout.js";

export const workflowInputSchema = z.strictObject({
  pipeline: pipelineInputSchema,
  outputDirectory: z.string().min(1).optional(),
});
const previousSchema = z.strictObject({ project: z.string(), feature: z.string(), document1: z.string(), document2: z.string().optional() });
const latestSchema = outputManifestSchema;
const transientArtifact = (name: string) => name.endsWith("/run.json") || name.endsWith("/document1.diff");
async function verifySnapshot(directory: string, artifacts: Record<string, string>) {
  for (const [name, expected] of Object.entries(artifacts)) {
    const file = path.join(directory, name);
    await safeDirectory(path.dirname(file));
    const stat = await lstat(file).catch(error => {
      if (missing(error)) throw new AnalysisError("INVALID_INPUT", "History snapshot is incomplete; use a new output directory or restore the snapshot");
      throw error;
    });
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "History target must be a regular non-symlink file");
    if (stat.size > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "History file exceeds safety limit");
    if (!transientArtifact(name)) {
      const bytes = await readFile(file);
      if (bytes.length > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "History file exceeds safety limit");
      if (bytes.toString("utf8") !== expected) throw new AnalysisError("INVALID_INPUT", "History snapshot was modified; use a new output directory or restore the snapshot");
    }
  }
}
async function removeGeneratedFile(file: string) {
  await safeDirectory(path.dirname(file));
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Output target must be a regular non-symlink file");
    await unlink(file);
    return true;
  } catch (error) { if (!missing(error)) throw error; return false; }
}
async function documentStatus(file: string, text: string): Promise<"created" | "updated" | "unchanged"> {
  await safeDirectory(path.dirname(file));
  const stat = await lstat(file).catch(error => { if (missing(error)) return undefined; throw error; });
  if (!stat) return "created";
  if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Output target must be a regular non-symlink file");
  if (stat.size > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Output file exceeds safety limit");
  const bytes = await readFile(file);
  if (bytes.length > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Output file exceeds safety limit");
  return bytes.equals(Buffer.from(text, "utf8")) ? "unchanged" : "updated";
}
export async function writeOutputs(result: PipelineResult, outputDirectory: string, stateDirectory: string) {
  const layout = outputLayout(result.project, outputDirectory, stateDirectory, result.feature);
  const document1Name = `${featureFolder(result.feature)}前端接口需求说明书.md`;
  const document2Name = `${featureFolder(result.feature)}前后端契约差异报告.md`;
  const latestFile = path.join(layout.analysisDirectory, "latest.json");
  const previousFile = projectFile(stateDirectory, stable([result.project, result.feature]), "versions");
  return locked(latestFile, () => locked(previousFile, async () => {
    const published = await readState(latestFile);
    const latest = published === undefined ? undefined : latestSchema.parse(published);
    if (latest && (latest.project !== result.project || latest.feature !== result.feature)) {
      throw new AnalysisError("INVALID_INPUT", "Feature output directory belongs to another project or feature");
    }
    const stored = await readState(previousFile);
    const previous = stored === undefined ? undefined : previousSchema.parse(stored);
    if (previous && (previous.project !== result.project || previous.feature !== result.feature)) {
      throw new AnalysisError("INVALID_INPUT", "Document version project or feature mismatch");
    }
    const current = { project: result.project, feature: result.feature, document1: result.document1 };
    const document1Changed = previous?.document1 !== result.document1;
    const document1File = path.join(layout.featureDirectory, document1Name);
    const publication: NonNullable<PipelineResult["publication"]> = {
      document1: { file: document1File, status: await documentStatus(document1File, result.document1) },
      updateTarget: { project: result.project, feature: result.feature, outputDirectory: layout.outputRootDirectory,
        existingFeatureDirectory: layout.featureDirectory, stateDirectory: layout.stateDirectory },
    };
    // A first publication has no previous document: a full-file add is not a reviewable change.
    const document1Diff = previous === undefined ? "# 首次发布，无历史版本可比较\n"
      : createTwoFilesPatch(`${document1Name}.previous`, document1Name, previous.document1, result.document1, "", "", { context: 3 });
    // Reusable analysis stays directly in 分析文件; review and runtime metadata are state, not analysis.
    const analysis: Record<string, string> = {
      "frontend.contract.json": stable(result.frontend) + "\n",
      "api-inventory.json": stable(result.apiInventory) + "\n",
      "coverage.json": stable(result.coverage) + "\n",
      "field-audit.json": stable(result.fieldAudit) + "\n",
      "analysis-quality.json": stable(result.quality) + "\n",
    };
    const state: Record<string, string> = {
      "review-context.json": stable(result.reviewContext) + "\n",
      "review-queue.json": stable(result.review) + "\n",
      "run.json": stable({ project: result.project, feature: result.feature, cache: result.cache, durationMs: result.durationMs,
        withinFiveMinutes: result.withinFiveMinutes, offline: result.offline,
        document1Changed, reviewPending: result.review.pending, quality: result.quality.summary,
        qualityStatus: result.quality.status }) + "\n",
    };
    const visible: Record<string, string> = {
      ...Object.fromEntries(Object.entries(analysis).map(([name, text]) => [`${ANALYSIS_DIRECTORY}/${name}`, text])),
      ...Object.fromEntries(Object.entries(state).map(([name, text]) => [`${ANALYSIS_DIRECTORY}/state/${name}`, text])),
      [document1Name]: result.document1,
    };
    // The immutable snapshot also keeps the change patch, which is never published at the analysis root.
    const artifacts: Record<string, string> = { ...visible, [`${ANALYSIS_DIRECTORY}/document1.diff`]: document1Diff };
    // Runtime timings and version patches must not create a new history entry on a warm rerun.
    const revision = digest(Object.fromEntries(Object.entries(artifacts).filter(([name]) => !transientArtifact(name)))).slice(7);
    const relativeRun = `runs/${revision}`;
    const runDirectory = path.join(layout.analysisDirectory, "runs", revision);
    const files = Object.keys(visible);
    const manifest = { project: result.project, feature: result.feature, revision, runDirectory: relativeRun, files };
    const snapshotFile = path.join(runDirectory, "manifest.json");
    const savedSnapshot = await readState(snapshotFile);
    if (savedSnapshot === undefined) {
      for (const [name, text] of Object.entries(artifacts)) await atomicWrite(path.join(runDirectory, name), text);
      await atomicWrite(snapshotFile, stable(manifest) + "\n");
    } else {
      if (stable(latestSchema.parse(savedSnapshot)) !== stable(manifest)) throw new AnalysisError("INVALID_INPUT", "History manifest mismatch");
      await verifySnapshot(runDirectory, artifacts);
    }
    for (const [name, text] of Object.entries(visible)) {
      if (name === document1Name && publication.document1.status === "unchanged") continue;
      await atomicWrite(path.join(layout.outputDirectory, name), text);
    }
    // Keep only files this layout publishes; drop manifest-tracked generated leftovers, never user files or runs/.
    const retained = new Set(files);
    const generatedName = (relative: string) => relative === document2Name
      || (relative.startsWith(`${ANALYSIS_DIRECTORY}/`) && !relative.slice(ANALYSIS_DIRECTORY.length + 1).includes("/")
        && [...ANALYSIS_FILES, ...STATE_FILES, "document1.diff", "backend.contract.json", "diff.json", "api-audit.md"]
          .includes(relative.slice(ANALYSIS_DIRECTORY.length + 1)));
    const removedLegacyFiles: string[] = [];
    for (const relative of (latest?.files ?? []).filter(name => !retained.has(name) && generatedName(name))) {
      const file = path.join(layout.featureDirectory, relative);
      if (await removeGeneratedFile(file)) removedLegacyFiles.push(file);
    }
    if (removedLegacyFiles.length) publication.removedLegacyFiles = removedLegacyFiles;
    // Commit pointer always resolves to a complete immutable snapshot, even during a failed update.
    await atomicWrite(latestFile, stable(manifest) + "\n");
    await atomicWrite(previousFile, stable(current) + "\n");
    const outputs = { ...layout, runDirectory, latestFile,
      apiInventoryFile: path.join(layout.analysisDirectory, "api-inventory.json"),
      coverageFile: path.join(layout.analysisDirectory, "coverage.json"),
      qualityFile: path.join(layout.analysisDirectory, "analysis-quality.json"),
      fieldAuditFile: path.join(layout.analysisDirectory, "field-audit.json"), document1File,
      analysisFiles: ANALYSIS_FILES.map(name => path.join(layout.analysisDirectory, name)),
      reviewContextFile: path.join(layout.analysisDirectory, "state", "review-context.json"),
      reviewQueueFile: path.join(layout.analysisDirectory, "state", "review-queue.json"),
      runFile: path.join(layout.analysisDirectory, "state", "run.json") };
    return { ...outputs, outputs, publication, document1Changed, document1Diff };
  }));
}
export async function runWorkflow(input: unknown) {
  checkBudget(input);
  const parsed = workflowInputSchema.parse(input);
  const pipeline = await resolvePipelineInput({ ...parsed.pipeline,
    outputDirectory: parsed.outputDirectory ?? parsed.pipeline.outputDirectory });
  const outputDirectory = pipeline.outputDirectory;
  // Create the feature folder and its analysis folder first, so every artifact has a stable home.
  const prepared = outputLayout(pipeline.project, outputDirectory, pipeline.stateDirectory, pipeline.feature ?? pipeline.project);
  await safeDirectory(prepared.featureDirectory);
  await safeDirectory(prepared.analysisDirectory);
  await safeDirectory(prepared.stateDirectory);
  const result = await runPipeline(pipeline);
  if (pipeline.qualityMode === "strict" && result.quality.status !== "checks-passed") {
    throw new AnalysisError("INVALID_INPUT", `Quality gate blocked publication: ${result.quality.summary.blocking} unresolved checks. Use build_contract and read_analysis quality to resolve them, or qualityMode=draft to save an explicitly unverified draft`);
  }
  const stateDirectory = outputLayout(pipeline.project, outputDirectory, pipeline.stateDirectory, result.feature).stateDirectory;
  const artifacts = await writeOutputs(result, outputDirectory, stateDirectory);
  result.outputs = artifacts.outputs;
  result.publication = artifacts.publication;
  return { result, ...artifacts };
}

export const notificationSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("github"), repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    pullRequest: z.number().int().positive(), tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).default("GITHUB_TOKEN") }),
  z.strictObject({ kind: z.literal("wecom"), webhookEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).default("WECOM_WEBHOOK_URL") }),
]);
export async function notify(input: unknown, message: string, options: { confirmed: boolean; offline: boolean }) {
  return withOffline(options.offline, async () => {
    requireNetwork();
    if (options.confirmed !== true) throw new AnalysisError("INVALID_INPUT", "External notification requires explicit confirmation");
    const target = notificationSchema.parse(input);
    let url: string, body: unknown, headers: Record<string, string> = { "Content-Type": "application/json" };
    if (target.kind === "github") {
      const token = process.env[target.tokenEnv];
      if (!token?.trim()) throw new AnalysisError("INVALID_INPUT", "GitHub token environment variable is missing");
      if (Buffer.byteLength(message) > 55_000) throw new AnalysisError("INPUT_TOO_LARGE", "PR comment exceeds limit; attach generated files instead");
      url = `https://api.github.com/repos/${target.repository}/issues/${target.pullRequest}/comments`;
      headers = { ...headers, Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
      body = { body: message };
    } else {
      const raw = process.env[target.webhookEnv];
      let webhook: URL;
      try { webhook = new URL(raw ?? ""); } catch { throw new AnalysisError("INVALID_INPUT", "WeCom webhook environment variable is missing or invalid"); }
      if (webhook.origin !== "https://qyapi.weixin.qq.com" || webhook.pathname !== "/cgi-bin/webhook/send" ||
        !webhook.searchParams.get("key") || webhook.username || webhook.password || webhook.hash) {
        throw new AnalysisError("INVALID_INPUT", "Only the official HTTPS WeCom robot webhook is allowed");
      }
      if (Buffer.byteLength(message) > 4000) throw new AnalysisError("INPUT_TOO_LARGE", "WeCom Markdown exceeds 4000 bytes; use a short summary");
      url = webhook.href; body = { msgtype: "markdown", markdown: { content: message } };
    }
    let response: Response;
    try { response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(15_000) }); }
    catch { throw new AnalysisError("NETWORK_ERROR", "Notification failed; no automatic retry to avoid duplicate sends"); }
    if (!response.ok) { await response.body?.cancel(); throw new AnalysisError("NETWORK_ERROR", "Notification target rejected the request"); }
    if (target.kind === "wecom") {
      const data = await response.json().catch(() => undefined) as { errcode?: number } | undefined;
      if (data?.errcode !== 0) throw new AnalysisError("NETWORK_ERROR", "WeCom did not acknowledge the notification");
    } else await response.body?.cancel();
    return { sent: true };
  });
}
export function workflowMessage(result: PipelineResult, document1Diff: string) {
  const safeFence = (text: string) => text.replaceAll("```", "` ` `");
  return `## Interface Contract: ${result.project} / ${result.feature}\n\nDocument changes:\n\n\`\`\`diff\n${safeFence(document1Diff)}\n\`\`\`\n\nQuality: ${result.quality.status}; unresolved checks: ${result.quality.summary.blocking}. Business accuracy is not measured.`;
}
export async function notifyWorkflow(target: unknown, result: PipelineResult, options: { stateDirectory: string; confirmed: boolean; offline: boolean }) {
  return withOffline(options.offline, async () => {
    requireNetwork();
    if (options.confirmed !== true) throw new AnalysisError("INVALID_INPUT", "Workflow delivery requires explicit confirmation");
    const destination = notificationSchema.parse(target);
    const file = projectFile(options.stateDirectory, stable([result.project, result.feature, destination]), "deliveries");
    return locked(file, async () => {
      const raw = await readState(file);
      const previous = raw === undefined ? undefined : previousSchema.parse(raw);
      const current = { project: result.project, feature: result.feature, document1: result.document1 };
      if (previous && stable(previous) === stable(current)) return { sent: false, unchanged: true };
      const patch = createTwoFilesPatch("document1.last-delivered.md", "document1.md", previous?.document1 ?? "", result.document1, "", "", { context: 3 });
      const message = destination.kind === "github" ? workflowMessage(result, patch) :
        `${result.project} / ${result.feature}\nDocument 1 changed: ${previous?.document1 !== result.document1}\n` +
        `Quality: ${result.quality.status}; unresolved checks: ${result.quality.summary.blocking}; review: ${result.review.pending}`;
      await notify(destination, message, options);
      // Failed/uncertain sends are never marked delivered; retry is a human choice.
      await atomicWrite(file, stable(current) + "\n");
      return { sent: true, unchanged: false };
    });
  });
}
