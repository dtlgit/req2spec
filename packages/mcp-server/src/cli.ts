#!/usr/bin/env node
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { readTextFile, withOffline } from "@req2spec/analysis-core";
import { getReviewQueue, notifyWorkflow, notificationSchema, pipelineInputSchema, runWorkflow, submitReview } from "@req2spec/workflow-core";

const configSchema = z.strictObject({
  pipeline: pipelineInputSchema, outputDirectory: z.string().min(1).optional(),
  notification: notificationSchema.optional(),
});
function options(args: string[], allowed: string[]) {
  const values: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (!allowed.includes(key) || values[key] !== undefined) throw new Error(`Unknown/duplicate option: ${key}`);
    if (["--offline", "--notify"].includes(key)) values[key] = "true";
    else {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value: ${key}`);
      values[key] = value;
    }
  }
  return values;
}
async function json(file: string) { return JSON.parse(await readTextFile(file)) as unknown; }
function resolveSource<T extends object>(source: T, root: string): T {
  if ("sources" in source && Array.isArray(source.sources)) return {
    ...source, sources: source.sources.map(item => resolveSource(item as object, root)),
  };
  return "path" in source && typeof source.path === "string" ? { ...source, path: path.resolve(root, source.path) } : source;
}
async function loadConfig(file: string, offline: boolean) {
  const parsed = configSchema.parse(await json(file));
  const root = path.dirname(path.resolve(file));
  if (parsed.pipeline.prd) parsed.pipeline.prd = resolveSource(parsed.pipeline.prd, root);
  if (parsed.pipeline.requirements) parsed.pipeline.requirements = resolveSource(parsed.pipeline.requirements, root);
  if (parsed.pipeline.demo) parsed.pipeline.demo.path = path.resolve(root, parsed.pipeline.demo.path);
  if (parsed.pipeline.stateDirectory) parsed.pipeline.stateDirectory = path.resolve(root, parsed.pipeline.stateDirectory);
  if (parsed.pipeline.existingFeatureDirectory) parsed.pipeline.existingFeatureDirectory = path.resolve(root, parsed.pipeline.existingFeatureDirectory);
  parsed.outputDirectory = path.resolve(root, parsed.outputDirectory ?? parsed.pipeline.outputDirectory);
  parsed.pipeline.outputDirectory = parsed.outputDirectory;
  parsed.pipeline.offline ||= offline;
  return parsed;
}
async function review(args: string[]) {
  const values = options(args, ["--context", "--decisions", "--by", "--reason"]);
  if (!values["--context"]) throw new Error("review requires --context <generated review-context.json>");
  const context = await json(values["--context"]) as Record<string, unknown>;
  const queue = await getReviewQueue(context);
  if (!queue.pending) { console.log("No pending reviews."); return; }
  let decisions: unknown;
  let by = values["--by"], reason = values["--reason"];
  if (values["--decisions"]) decisions = await json(values["--decisions"]);
  else {
    if (!stdin.isTTY) throw new Error("Interactive review requires a terminal; provide --decisions, --by and --reason");
    const rl = createInterface({ input: stdin, output: stdout });
    try {
      const pending = queue.items.filter(item => item.status === "pending");
      pending.forEach((item, i) => console.log(`${i + 1}. ${item.side} ${item.label}\n${JSON.stringify(item.evidence)}\n${item.reasons.join(", ")}`));
      const index = Number(await rl.question("Review item number (one at a time): ")) - 1;
      const item = pending[index];
      if (!item) throw new Error("Invalid item number");
      const action = await rl.question("Action (confirm/reject/correct): ");
      if (!["confirm", "reject", "correct"].includes(action)) throw new Error("Invalid action");
      const patch = action === "correct" ? JSON.parse(await rl.question("Scalar correction JSON (type/required/nullable/enum/desc): ")) as unknown : undefined;
      by ??= await rl.question("Reviewer: ");
      reason ??= await rl.question("Reason: ");
      if (await rl.question("Persist this human decision? (yes/no): ") !== "yes") { console.log("Cancelled."); return; }
      decisions = [{ id: item.id, action, ...(patch ? { patch } : {}) }];
    } finally { rl.close(); }
  }
  const updated = await submitReview({ ...context, baseline: queue.baseline, expectedRevision: queue.revision,
    confirmed: true, confirmedBy: by, reason, decisions });
  console.log(JSON.stringify(updated, null, 2));
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "--help" || command === "help") {
    console.log(`req2spec [--offline] [--transport stdio|http]
req2spec run --config <file> [--offline] [--notify]
req2spec watch --config <file> [--offline] [--notify] [--interval <ms>]
req2spec review --context <file> [--decisions <file> --by <name> --reason <text>]
Default command starts MCP stdio. Generates one frontend interface document; backend comparison is not supported.
Use pipeline.qualityMode=strict to block publication on unresolved checks. Workflows are offline by default; notification requires --notify.`);
    return;
  }
  if (command === "review") { await review(args); return; }
  if (command === "mapping") {
    throw new Error("Backend comparison and mapping have been removed; use unified requirements with run");
  }
  if (command === "run" || command === "watch") {
    const values = options(args, ["--config", "--offline", "--notify", ...(command === "watch" ? ["--interval"] : [])]);
    if (!values["--config"]) throw new Error("Workflow requires --config");
    const config = await loadConfig(values["--config"], values["--offline"] === "true");
    if (values["--notify"] && (!config.notification || config.pipeline.offline)) throw new Error("Notification needs a configured target and explicit offline:false");
    const interval = Number(values["--interval"] ?? 2000);
    if (!Number.isInteger(interval) || interval < 1000 || interval > 300_000) throw new Error("Watch interval must be 1000..300000 ms");
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (command === "watch") { process.once("SIGINT", stop); process.once("SIGTERM", stop); }
    try {
      do {
        const run = await runWorkflow({ pipeline: config.pipeline, outputDirectory: config.outputDirectory });
        console.log(JSON.stringify({ ...run.outputs, publication: run.result.publication, durationMs: run.result.durationMs,
          cache: run.result.cache, reviewPending: run.result.review.pending, quality: run.result.quality }));
        if (values["--notify"]) {
          await notifyWorkflow(config.notification, run.result, {
            stateDirectory: run.stateDirectory, confirmed: true, offline: config.pipeline.offline,
          });
        }
        if (!run.result.withinFiveMinutes) throw new Error("Pipeline exceeded five-minute performance gate");
        if (command === "run") break;
        await delay(interval, undefined, { signal: controller.signal }).catch(error => { if (!controller.signal.aborted) throw error; });
      } while (!controller.signal.aborted);
    } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
    return;
  }
  await withOffline(process.env.MCP_OFFLINE === "1", () => import("./index.js"));
}
main().catch(error => {
  console.error(error instanceof z.ZodError ? "Invalid configuration or review input" : error instanceof Error ? error.message : "Command failed");
  process.exitCode = 1;
});
