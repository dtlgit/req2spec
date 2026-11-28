import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { offlineMode, readPublicTextUrl, requireNetwork, withOffline } from "../packages/analysis-core/src/index.js";
import { withOffline as withPipelineOffline } from "@req2spec/analysis-core";
import { contractSchema, type Contract } from "../packages/contract-schema/src/index.js";
import { diffContracts, digest } from "../packages/diff-engine/src/index.js";
import { ContentCache, aggregate, applyReviews, atomicWrite, evaluate, getReviewQueue, notify, notifyWorkflow,
  regressions, runPipeline, runWorkflow, submitReview, workflowMessage, featureFolder, projectFeatureFolder, ANALYSIS_DIRECTORY,
  FINAL_DIRECTORY, outputLayout } from "../packages/workflow-core/src/index.js";
import { scenarios, field, contract } from "../fixtures/stage-4/cases.mjs";

const folders: string[] = [];
const document1Name = "签到前端接口需求说明书.md";
const document2Name = "签到前后端契约差异报告.md";
async function temporary() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "stage5-"));
  folders.push(directory);
  return directory;
}
afterEach(async () => {
  vi.unstubAllEnvs(); vi.restoreAllMocks();
  for (const directory of folders.splice(0)) {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("stage5-")) throw new Error("Unsafe test cleanup");
    await rm(directory, { recursive: true, force: true });
  }
});
async function pipelineInput() {
  const stateDirectory = await temporary();
  return { project: "synthetic-stage5", feature: "签到", prd: { path: path.resolve("fixtures/reference/case-01-sign/prd.md") },
    demo: { path: path.resolve("fixtures/reference/case-01-sign/demo") },
    stateDirectory };
}
async function context(frontend?: Contract) {
  const inputs = scenarios().mixed;
  const stateDirectory = await temporary();
  const front = frontend ?? inputs.frontend;
  const diff = await diffContracts({ frontend: front, backend: inputs.backend, mappingDirectory: path.join(stateDirectory, "mappings") });
  return { frontend: front, backend: inputs.backend, diff, stateDirectory };
}
async function decision(ctx: Awaited<ReturnType<typeof context>>, action: "confirm" | "reject" | "correct", kind = "field", patch?: object) {
  const queue = await getReviewQueue(ctx);
  const item = queue.items.find(item => item.kind === kind)!;
  expect(item).toBeDefined();
  return { ...ctx, baseline: queue.baseline, expectedRevision: queue.revision, confirmed: true,
    confirmedBy: "human-test", reason: "test evidence checked", decisions: [{ id: item.id, action, ...(patch ? { patch } : {}) }] };
}

describe("content cache and immutable workflow", () => {
  it("hits all deterministic stages and produces identical document bytes on repeat", async () => {
    const input = await pipelineInput();
    const cold = await runPipeline(input), warm = await runPipeline(input);
    expect(cold.cache.misses).toEqual(["prd", "demo", "frontend", "document1"]);
    expect(warm.cache.misses).toEqual([]);
    expect(warm.frontend).toEqual(cold.frontend);
    expect(warm.document1).toBe(cold.document1);
    expect(warm.quality).toEqual(cold.quality);
    expect(cold.withinFiveMinutes).toBe(true);
    expect(cold.offline).toBe(true);
  });
  it("PRD-only change reuses demo analysis", async () => {
    const input = await pipelineInput();
    await runPipeline(input);
    const changed = await runPipeline({ ...input, prd: { text: (await readFile(input.prd.path, "utf8")) + "\n## Changed\nNew explicit requirement." } });
    expect(changed.cache.hits).toContain("demo");
    expect(changed.cache.misses).toEqual(expect.arrayContaining(["prd", "frontend"]));
    expect(changed.cache.misses).not.toContain("demo");
  });
  it("rejects removed backend input without changing cached source stages", async () => {
    const input = await pipelineInput();
    await runPipeline(input);
    await expect(runPipeline({ ...input, apiDoc: { source: { text: "obsolete backend" } } })).rejects.toThrow("apiDoc");
    expect((await runPipeline(input)).cache.misses).toEqual([]);
  });
  it("demo content changes invalidate demo/frontend while retaining PRD", async () => {
    const input = await pipelineInput(), demo = await temporary();
    await writeFile(path.join(demo, "App.vue"), "<template><p>{{ rewards.points }}</p></template>");
    const first = await runPipeline({ ...input, demo: { path: demo } });
    await writeFile(path.join(demo, "App.vue"), "<template><p>{{ rewards.points }}</p>\n<p>{{ rewards.title }}</p></template>");
    const next = await runPipeline({ ...input, demo: { path: demo } });
    expect(next.frontend.meta).not.toEqual(first.frontend.meta);
    expect(next.cache.hits).toContain("prd");
    expect(next.cache.misses).toEqual(expect.arrayContaining(["demo", "frontend"]));
    expect(next.frontend.endpoints.some(endpoint => endpoint.response.fields.some(field => field.name === "title"))).toBe(true);
  });
  it("excludes generated state/output from demo hashes", async () => {
    const input = await pipelineInput(), demo = await temporary();
    await cp(input.demo.path, demo, { recursive: true });
    const pipeline = { ...input, demo: { path: demo }, stateDirectory: path.join(demo, ".req2spec") };
    const first = await runWorkflow({ pipeline, outputDirectory: path.join(demo, "req2spec-output") });
    const repeated = await runWorkflow({ pipeline, outputDirectory: path.join(demo, "req2spec-output") });
    expect(repeated.result.frontend.meta.demoHash).toBe(first.result.frontend.meta.demoHash);
    expect(repeated.result.cache.misses).toEqual([]);
    await mkdir(path.join(demo, ".req2spec", "extra"), { recursive: true });
    await writeFile(path.join(demo, ".req2spec", "extra", "generated.json"), '{"internal":"not demo"}');
    expect((await runPipeline(pipeline)).cache.misses).toEqual([]);
  });
  it("rerenders local evidence links when identical inputs move to another directory", async () => {
    const input = await pipelineInput(), moved = await temporary();
    const first = await runPipeline(input);
    await cp(input.demo.path, path.join(moved, "demo"), { recursive: true });
    await cp(input.prd.path, path.join(moved, "prd.md"));
    const next = await runPipeline({ ...input, prd: { path: path.join(moved, "prd.md") }, demo: { path: path.join(moved, "demo") } });
    expect(next.cache.hits).toEqual(expect.arrayContaining(["prd", "demo", "frontend"]));
    expect(next.cache.misses).toEqual(["document1"]);
    expect(next.document1).toContain(path.join(moved, "demo", "sign-panel.vue").replaceAll("\\", "/"));
    expect(next.document1).not.toBe(first.document1);
    expect(next.quality).toEqual(first.quality);
  });
  it.each(["broken-json", "wrong-checksum", "wrong-schema"])("repairs %s cache without accepting corrupt values", async mode => {
    const directory = await temporary();
    const compute = vi.fn(() => ({ n: 1 }));
    const schema = z.strictObject({ n: z.number() });
    await new ContentCache(directory).get("test", {}, schema, compute);
    const file = path.join(directory, "cache", (await readdir(path.join(directory, "cache")))[0]!);
    const original = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, mode === "broken-json" ? "{" : JSON.stringify({ ...original,
      value: mode === "wrong-schema" ? { n: "invalid" } : { n: 2 } }));
    const cache = new ContentCache(directory);
    expect(await cache.get("test", {}, schema, compute)).toEqual({ n: 1 });
    expect(cache.misses).toEqual(["test"]);
    expect(compute).toHaveBeenCalledTimes(2);
  });
  it("serializes concurrent cache writers and verifies content", async () => {
    const directory = await temporary(), compute = vi.fn(() => ({ n: 1 }));
    const values = await Promise.all(Array.from({ length: 4 }, () => new ContentCache(directory).get("test", {}, z.object({ n: z.number() }), compute)));
    expect(values).toEqual(Array.from({ length: 4 }, () => ({ n: 1 })));
    expect(compute).toHaveBeenCalledTimes(1);
    expect((await readdir(path.join(directory, "cache"))).filter(file => !file.endsWith(".json"))).toEqual([]);
  });
  it("does not cache failed computation", async () => {
    const cache = new ContentCache(await temporary());
    await expect(cache.get("bad", {}, z.number(), () => { throw new Error("failed"); })).rejects.toThrow("failed");
    expect(await cache.get("bad", {}, z.number(), () => 42)).toBe(42);
  });
  it("writes committed run snapshots and document1 version patches", async () => {
    const pipeline = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline, outputDirectory });
    expect(first.document1Changed).toBe(true);
    const latest = JSON.parse(await readFile(first.latestFile, "utf8"));
    expect(path.resolve(first.analysisDirectory, latest.runDirectory)).toBe(first.runDirectory);
    expect((await readdir(first.outputDirectory)).sort()).toEqual([ANALYSIS_DIRECTORY, document1Name].sort());
    expect(first.finalDirectory).toBe(first.featureDirectory);
    expect(path.dirname(first.document1File)).toBe(first.featureDirectory);
    expect((await readdir(first.runDirectory)).sort()).toEqual([ANALYSIS_DIRECTORY, "manifest.json", document1Name].sort());
    expect(first.result.document1.split("\n")[0]).toBe("# 签到前端接口需求说明书 v0.1");
    expect(latest).toMatchObject({ project: pipeline.project, feature: pipeline.feature });
    const firstMetadata = await readFile(path.join(first.runDirectory, ANALYSIS_DIRECTORY, "state", "run.json"), "utf8");
    const repeated = await runWorkflow({ pipeline, outputDirectory });
    expect(repeated.document1Changed).toBe(false);
    expect(repeated.runDirectory).toBe(first.runDirectory);
    expect(await readFile(path.join(first.runDirectory, ANALYSIS_DIRECTORY, "state", "run.json"), "utf8")).toBe(firstMetadata);
    expect(await readdir(path.join(first.analysisDirectory, "runs"))).toHaveLength(1);
    const next = await runWorkflow({ pipeline: { ...pipeline, prd: { text: "# Changed PRD\n## Additional flow" } }, outputDirectory });
    expect(next.document1Changed).toBe(true);
    expect(next.document1Diff).toContain("@@");
    expect(await readFile(path.join(first.runDirectory, document1Name), "utf8")).toBe(first.result.document1);
    expect(await readFile(next.document1File, "utf8")).toBe(next.result.document1);
    expect(workflowMessage(next.result, next.document1Diff)).toContain("Document changes");
    expect(workflowMessage(next.result, next.document1Diff)).toContain("Business accuracy is not measured");
  });
  it("cleans only manifest-tracked legacy comparison files, preserving history and user files", async () => {
    const pipeline = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline, outputDirectory });
    await writeFile(path.join(first.finalDirectory, "user-notes.md"), "preserved");
    const legacy = [document2Name, ...["backend.contract.json", "diff.json"].map(name => `${ANALYSIS_DIRECTORY}/${name}`)];
    const manifest = JSON.parse(await readFile(first.latestFile, "utf8"));
    for (const name of legacy) await writeFile(path.join(first.featureDirectory, name), "legacy");
    const history = path.join(first.analysisDirectory, "runs", "legacy");
    await mkdir(history);
    await writeFile(path.join(history, document2Name), "immutable legacy");
    await writeFile(path.join(first.analysisDirectory, "api-audit.md"), "untracked user audit");
    await writeFile(first.latestFile, JSON.stringify({ ...manifest, files: [...manifest.files, ...legacy] }));
    const run = await runWorkflow({ pipeline, outputDirectory });
    expect(run.result).not.toHaveProperty("backend");
    expect(run.outputs).not.toHaveProperty("document2File");
    expect(run.result.publication?.removedLegacyFiles).toEqual(legacy.map(name => path.join(first.featureDirectory, name)));
    expect(await readdir(run.finalDirectory)).not.toContain(document2Name);
    for (const name of ["backend.contract.json", "diff.json"]) {
      expect(await readdir(run.analysisDirectory)).not.toContain(name);
    }
    expect(await readFile(path.join(run.finalDirectory, "user-notes.md"), "utf8")).toBe("preserved");
    expect(await readFile(path.join(history, document2Name), "utf8")).toBe("immutable legacy");
    expect(await readFile(path.join(first.analysisDirectory, "api-audit.md"), "utf8")).toBe("untracked user audit");
  });
  it("binds repeat generation to the original files and reports actual publication changes", async () => {
    const { stateDirectory: _state, ...input } = await pipelineInput();
    const outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline: { ...input, outputDirectory } });
    expect(first.result.publication?.document1).toEqual({ file: first.document1File, status: "created" });
    expect(first.outputRootDirectory).toBe(outputDirectory);
    const target = first.result.publication!.updateTarget;
    const modifiedAt = (await stat(first.document1File)).mtimeMs;
    const warm = await runWorkflow({ pipeline: { ...input, ...target } });
    expect(warm.result.publication?.document1.status).toBe("unchanged");
    expect(warm.runDirectory).toBe(first.runDirectory);
    expect((await stat(first.document1File)).mtimeMs).toBe(modifiedAt);
    const { feature: _feature, ...withoutFeature } = input;
    const next = await runWorkflow({ pipeline: { ...withoutFeature, existingFeatureDirectory: first.featureDirectory,
      prd: { text: "# Changed PRD\n## Additional flow" } }, outputDirectory: first.featureDirectory });
    expect(next.result.feature).toBe(input.feature);
    expect(next.result.publication?.document1.status).toBe("updated");
    expect(next.document1File).toBe(first.document1File);
    expect(next.stateDirectory).toBe(first.stateDirectory);
    expect(await readFile(first.document1File, "utf8")).toBe(next.result.document1);
    expect(await readFile(path.join(first.runDirectory, document1Name), "utf8")).toBe(first.result.document1);
    expect(await readdir(outputDirectory)).toEqual([projectFeatureFolder(input.project, input.feature)]);
    expect(first.projectDirectory).toBe(first.featureDirectory);
    expect((await readdir(first.featureDirectory)).sort()).toEqual([ANALYSIS_DIRECTORY, document1Name].sort());
  });
  it("preserves an explicit original state directory through the returned update target", async () => {
    const input = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline: input, outputDirectory });
    const { stateDirectory: _state, ...sources } = input;
    const next = await runWorkflow({ pipeline: { ...sources, ...first.result.publication!.updateTarget } });
    expect(next.stateDirectory).toBe(input.stateDirectory);
    expect(next.result.cache.misses).toEqual([]);
    expect(next.result.publication?.document1.status).toBe("unchanged");
  });
  it("reports updated when restoring a changed current file even if the generated baseline is unchanged", async () => {
    const input = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline: input, outputDirectory });
    await writeFile(first.document1File, "manually edited current document");
    const next = await runWorkflow({ pipeline: { ...input, ...first.result.publication!.updateTarget } });
    expect(next.document1Changed).toBe(false);
    expect(next.result.publication?.document1.status).toBe("updated");
    expect(await readFile(first.document1File, "utf8")).toBe(first.result.document1);
    await rm(first.document1File);
    const restored = await runWorkflow({ pipeline: { ...input, ...first.result.publication!.updateTarget } });
    expect(restored.result.publication?.document1.status).toBe("created");
    expect(restored.document1File).toBe(first.document1File);
  });
  it.each(["project", "feature", "missing", "wrong-directory", "nested-root"])(
    "rejects %s update mistakes without creating alternative final folders", async mode => {
      const input = await pipelineInput(), outputDirectory = await temporary();
      const first = await runWorkflow({ pipeline: input, outputDirectory });
      const pipeline = { ...input, ...first.result.publication!.updateTarget };
      if (mode === "project") pipeline.project = "another-project";
      if (mode === "feature") pipeline.feature = "another-feature";
      if (mode === "missing") pipeline.existingFeatureDirectory = path.join(outputDirectory, "missing", "feature");
      if (mode === "wrong-directory") {
        pipeline.existingFeatureDirectory = path.join(outputDirectory, "other", "feature");
        await mkdir(path.join(pipeline.existingFeatureDirectory, ANALYSIS_DIRECTORY), { recursive: true });
        await cp(first.latestFile, path.join(pipeline.existingFeatureDirectory, ANALYSIS_DIRECTORY, "latest.json"));
      }
      if (mode === "nested-root") {
        const { existingFeatureDirectory: _existing, ...unbound } = pipeline;
        await expect(runWorkflow({ pipeline: { ...unbound, outputDirectory: first.featureDirectory } })).rejects.toThrow("parent root");
      } else {
        await expect(runWorkflow({ pipeline })).rejects.toThrow(/existing feature|mismatch/);
      }
      expect(await readFile(first.document1File, "utf8")).toBe(first.result.document1);
      expect(first.projectDirectory).toBe(first.featureDirectory);
      expect((await readdir(first.featureDirectory)).sort()).toEqual([ANALYSIS_DIRECTORY, document1Name].sort());
      expect(await readdir(outputDirectory)).not.toContain("another-project");
    });
  it("rejects an existing feature junction before reading or writing its target", async ({ skip }) => {
    const input = await pipelineInput(), outputDirectory = await temporary(), links = await temporary();
    const first = await runWorkflow({ pipeline: input, outputDirectory });
    const link = path.join(links, "linked-feature");
    try { await symlink(first.featureDirectory, link, process.platform === "win32" ? "junction" : "dir"); }
    catch { skip(); return; }
    await expect(runWorkflow({ pipeline: { ...input, existingFeatureDirectory: link } })).rejects.toThrow("symlinks");
    expect(await readFile(first.document1File, "utf8")).toBe(first.result.document1);
  });
  it("consolidates default state and isolates features under the same output root", async () => {
    const { stateDirectory: _state, ...input } = await pipelineInput();
    const outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline: { ...input, project: "产品平台", feature: "产品筛选", outputDirectory } });
    const second = await runWorkflow({ pipeline: { ...input, project: "产品平台", feature: "产品管理", outputDirectory } });
    expect(first.projectDirectory).toBe(first.featureDirectory);
    expect(first.outputDirectory).toBe(path.join(outputDirectory, "产品平台-产品筛选"));
    expect(first.featureDirectory).toBe(first.outputDirectory);
    expect(first.stateDirectory).toBe(path.join(first.analysisDirectory, "state"));
    expect(first.result.reviewContext.stateDirectory).toBe(first.stateDirectory);
    expect(second.outputDirectory).not.toBe(first.outputDirectory);
    expect((await readdir(outputDirectory)).sort()).toEqual(["产品平台-产品筛选", "产品平台-产品管理"]);
    expect(second.featureDirectory).toBe(path.join(outputDirectory, "产品平台-产品管理"));
    expect(path.basename(first.document1File)).toBe("产品筛选前端接口需求说明书.md");
    expect(first.result.frontend.meta.project).toBe("产品平台");
    expect(await readFile(first.document1File, "utf8")).toBe(first.result.document1);
  });
  it("isolates the same feature across different projects", async () => {
    const { stateDirectory: _state, ...input } = await pipelineInput();
    const outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline: { ...input, project: "平台甲", outputDirectory } });
    const second = await runWorkflow({ pipeline: { ...input, project: "平台乙", outputDirectory } });
    expect((await readdir(outputDirectory)).sort()).toEqual(["平台乙-签到", "平台甲-签到"]);
    expect(first.featureDirectory).toBe(path.join(outputDirectory, "平台甲-签到"));
    expect(second.featureDirectory).toBe(path.join(outputDirectory, "平台乙-签到"));
    expect(first.stateDirectory).not.toBe(second.stateDirectory);
    expect(path.basename(first.document1File)).toBe(path.basename(second.document1File));
  });
  it("defaults legacy calls to project-project without modifying old output folders", async () => {
    const { feature: _feature, stateDirectory: _state, ...input } = await pipelineInput();
    const outputDirectory = await temporary();
    const oldFile = path.join(outputDirectory, input.project, FINAL_DIRECTORY, "document1.md");
    await mkdir(path.dirname(oldFile), { recursive: true });
    await writeFile(oldFile, "old user output");
    const run = await runWorkflow({ pipeline: { ...input, outputDirectory } });
    expect(run.result.feature).toBe(input.project);
    expect(run.outputDirectory).toBe(path.join(outputDirectory, projectFeatureFolder(input.project, input.project)));
    expect(path.basename(run.document1File)).toBe(`${input.project}前端接口需求说明书.md`);
    expect(await readFile(oldFile, "utf8")).toBe("old user output");
  });
  it("keeps feature version baselines separate even with a shared explicit state directory", async () => {
    const input = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline: input, outputDirectory });
    const second = await runWorkflow({ pipeline: { ...input, feature: "积分" }, outputDirectory });
    expect(second.document1Changed).toBe(true);
    expect(second.result.cache.hits).toContain("frontend");
    expect(second.result.cache.misses).toContain("document1");
    const repeated = await runWorkflow({ pipeline: input, outputDirectory });
    expect(repeated.document1Changed).toBe(false);
    expect(repeated.runDirectory).toBe(first.runDirectory);
    expect(await readdir(path.join(input.stateDirectory, "versions"))).toHaveLength(2);
  });
  it("publishes directly in the feature folder while preserving files from the previous layout", async () => {
    const pipeline = await pipelineInput(), outputDirectory = await temporary();
    const layout = outputLayout(pipeline.project, outputDirectory, pipeline.stateDirectory, pipeline.feature);
    const legacyDirectory = path.join(layout.featureDirectory, FINAL_DIRECTORY);
    await mkdir(legacyDirectory, { recursive: true });
    await writeFile(path.join(legacyDirectory, document1Name), "previous generated document");
    await writeFile(path.join(legacyDirectory, "user-notes.md"), "user notes");
    const first = await runWorkflow({ pipeline, outputDirectory });
    const second = await runWorkflow({ pipeline, outputDirectory });
    expect(second.runDirectory).toBe(first.runDirectory);
    expect(second.document1File).toBe(path.join(layout.featureDirectory, document1Name));
    expect(await readFile(second.document1File, "utf8")).toBe(second.result.document1);
    expect(await readFile(path.join(legacyDirectory, document1Name), "utf8")).toBe("previous generated document");
    expect(await readFile(path.join(legacyDirectory, "user-notes.md"), "utf8")).toBe("user notes");
    const latest = JSON.parse(await readFile(second.latestFile, "utf8"));
    expect(latest.files).toContain(document1Name);
    expect(latest.files.some((name: string) => name.startsWith(`${FINAL_DIRECTORY}/`))).toBe(false);
  });
  it("excludes custom consolidated output and state folders within the demo", async () => {
    const { stateDirectory: _state, ...input } = await pipelineInput();
    const demo = await temporary();
    await cp(input.demo.path, demo, { recursive: true });
    const pipeline = { ...input, demo: { path: demo }, outputDirectory: path.join(demo, "my-results") };
    const first = await runWorkflow({ pipeline });
    const second = await runWorkflow({ pipeline });
    expect(second.result.cache.misses).toEqual([]);
    expect(second.runDirectory).toBe(first.runDirectory);
    expect(second.result.frontend.meta.demoHash).toBe(first.result.frontend.meta.demoHash);
  });
  it.each(["../escape", "..\\escape", "CON", "NUL.txt", "name.", "Report", "name/name", "name:name", "a".repeat(200)])(
    "makes a safe feature directory for %s", project => {
      const folder = featureFolder(project);
      expect(folder).not.toMatch(/[<>:"/\\|?*\u0000-\u001f]/);
      expect(folder).not.toMatch(/[. ]$/);
      expect(folder).not.toMatch(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i);
      expect(Array.from(folder).length).toBeLessThanOrEqual(77);
      expect(path.dirname(path.resolve("output", folder))).toBe(path.resolve("output"));
      const layout = outputLayout(project, "output", undefined, project);
      expect(path.dirname(layout.projectDirectory)).toBe(path.resolve("output"));
      expect(path.dirname(layout.featureDirectory)).toBe(layout.outputRootDirectory);
      expect(layout.projectDirectory).toBe(layout.featureDirectory);
    });
  it("does not merge names that normalize to the same Windows filename", () => {
    const names = ["report", "Report", "name/name", "name:name", "name-name", "name.", "name"];
    expect(new Set(names.map(name => featureFolder(name).toLowerCase())).size).toBe(names.length);
  });
  it("keeps combined names readable and separates ambiguous project-feature pairs", () => {
    expect(projectFeatureFolder("产品平台", "产品管理")).toBe("产品平台-产品管理");
    const pairs = [["a-b", "c"], ["a", "b-c"], ["a-b-c", "d"], ["a", "b-c-d"],
      ["report", "功能"], ["Report", "功能"], ["name/name", "功能"], ["name:name", "功能"]];
    const names = pairs.map(([project, feature]) => projectFeatureFolder(project!, feature!));
    expect(new Set(names.map(name => name.toLowerCase())).size).toBe(pairs.length);
    for (const name of names) {
      expect(name).not.toMatch(/[<>:"/\\|?*\u0000-\u001f]/);
      expect(path.dirname(path.resolve("output", name))).toBe(path.resolve("output"));
    }
  });
  it("publishes ambiguous combined names independently and updates each original target", async () => {
    const { stateDirectory: _state, ...input } = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline: { ...input, project: "a-b", feature: "c", outputDirectory } });
    const second = await runWorkflow({ pipeline: { ...input, project: "a", feature: "b-c", outputDirectory } });
    expect(first.featureDirectory).not.toBe(second.featureDirectory);
    expect(first.stateDirectory).not.toBe(second.stateDirectory);
    expect(await readdir(outputDirectory)).toHaveLength(2);
    for (const run of [first, second]) {
      const repeated = await runWorkflow({ pipeline: { ...input, ...run.result.publication!.updateTarget } });
      expect(repeated.document1File).toBe(run.document1File);
      expect(repeated.outputRootDirectory).toBe(outputDirectory);
      expect(repeated.result.publication?.document1.status).toBe("unchanged");
    }
  });
  it("rejects bound legacy nested folders without moving or replacing their files", async () => {
    const input = await pipelineInput(), outputDirectory = await temporary();
    const directory = path.join(outputDirectory, featureFolder(input.project), featureFolder(input.feature));
    const analysis = path.join(directory, ANALYSIS_DIRECTORY);
    await mkdir(analysis, { recursive: true });
    await writeFile(path.join(analysis, "latest.json"), JSON.stringify({
      project: input.project, feature: input.feature, revision: "legacy", runDirectory: "runs/legacy", files: [document1Name],
    }));
    await writeFile(path.join(directory, document1Name), "legacy document");
    await expect(runWorkflow({ pipeline: { ...input, existingFeatureDirectory: directory, outputDirectory } }))
      .rejects.toThrow("Legacy nested folders are not migrated automatically");
    expect(await readFile(path.join(directory, document1Name), "utf8")).toBe("legacy document");
    expect(await readdir(outputDirectory)).toEqual([featureFolder(input.project)]);
  });
  it.each(["missing", "modified"])("refuses to republish a %s immutable snapshot", async mode => {
    const pipeline = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline, outputDirectory });
    const historyFile = path.join(first.runDirectory, document1Name);
    if (mode === "missing") await rm(historyFile);
    else await writeFile(historyFile, "modified history");
    const latest = await readFile(first.latestFile, "utf8");
    await expect(runWorkflow({ pipeline, outputDirectory })).rejects.toThrow(/History snapshot/);
    expect(await readFile(first.latestFile, "utf8")).toBe(latest);
    expect(await readFile(first.document1File, "utf8")).toBe(first.result.document1);
  });
  it("leaves the commit pointer and old snapshot intact when current publication fails", async () => {
    const pipeline = await pipelineInput(), outputDirectory = await temporary();
    const first = await runWorkflow({ pipeline, outputDirectory });
    const latest = await readFile(first.latestFile, "utf8");
    await rm(first.document1File);
    await mkdir(first.document1File);
    await expect(runWorkflow({ pipeline: { ...pipeline, prd: { text: "# Updated PRD" } }, outputDirectory })).rejects.toThrow("non-symlink");
    expect(await readFile(first.latestFile, "utf8")).toBe(latest);
    expect(await readFile(path.join(first.runDirectory, document1Name), "utf8")).toBe(first.result.document1);
  });
  it("serializes publication for a feature even with different explicit state locations", async () => {
    const input = await pipelineInput(), outputDirectory = await temporary(), otherState = await temporary();
    const runs = await Promise.all([
      runWorkflow({ pipeline: input, outputDirectory }),
      runWorkflow({ pipeline: { ...input, stateDirectory: otherState, prd: { text: "# Other PRD" } }, outputDirectory }),
    ]);
    const latest = JSON.parse(await readFile(runs[0]!.latestFile, "utf8"));
    const committed = path.resolve(runs[0]!.analysisDirectory, latest.runDirectory);
    expect(runs.some(run => run.runDirectory === committed)).toBe(true);
    const current = await readFile(runs[0]!.document1File, "utf8");
    expect(current).toBe(await readFile(path.join(committed, document1Name), "utf8"));
    for (const run of runs) {
      expect(await readFile(path.join(run.runDirectory, document1Name), "utf8")).toBe(run.result.document1);
    }
  });
  it("rejects generated output symlinks without changing their targets", async ({ skip }) => {
    const directory = await temporary(), target = path.join(directory, "target");
    await writeFile(target, "preserved");
    const link = path.join(directory, "link");
    try { await symlink(target, link); } catch { skip(); return; }
    await expect(atomicWrite(link, "changed")).rejects.toThrow("non-symlink");
    expect(await readFile(target, "utf8")).toBe("preserved");
  });
});

describe("baseline-bound human reviews", () => {
  it.each([{ confidence: 0.69 }, { parseConfidence: "low" }])("queues low-confidence nested fields: %j", async options => {
    const frontend = contract("frontend", [], [field("frontend", "items", { type: "array",
      items: field("frontend", "$item", { type: "object", children: [field("frontend", "id", options)] }) })]);
    const queue = await getReviewQueue({ frontend, stateDirectory: await temporary() });
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]!.pointer).toBe("/endpoints/0/response/fields/0/items/children/0");
  });
  it("folds requirement-derived fields into their candidate endpoint instead of queueing each field", async () => {
    const frontend = contract("frontend", [], [field("frontend", "points", { confidence: 0.5 })]);
    frontend.endpoints[0]!.extensions = { ...frontend.endpoints[0]!.extensions, "x-proposed": true };
    frontend.endpoints[0]!.response.fields[0]!.extensions = { ...frontend.endpoints[0]!.response.fields[0]!.extensions,
      "x-business-supplement": true };
    const queue = await getReviewQueue({ frontend, stateDirectory: await temporary() });
    expect(queue.items.filter(item => item.kind === "field")).toHaveLength(0);
    const endpointItem = queue.items.find(item => item.kind === "endpoint")!;
    expect(endpointItem.reasons).toContain("LOW_CONFIDENCE_FIELDS×1");
    expect(queue.pending).toBe(1);
  });
  it("does not queue confidence exactly 0.7 by threshold alone", async () => {
    const queue = await getReviewQueue({ frontend: contract("frontend", [], [field("frontend", "points", { confidence: 0.7 })]),
      stateDirectory: await temporary() });
    expect(queue.pending).toBe(0);
  });
  it("queues low parser confidence endpoints and naming mismatches", async () => {
    const ctx = await context();
    ctx.frontend.endpoints[0]!.parseConfidence = "low";
    const { diff: _diff, ...withoutDiff } = ctx;
    const endpointQueue = await getReviewQueue(withoutDiff);
    expect(endpointQueue.items.some(item => item.kind === "endpoint")).toBe(true);
    const namingQueue = await getReviewQueue(await context());
    expect(namingQueue.items.some(item => item.label.includes("NAMING_MISMATCH"))).toBe(true);
  });
  it.each(["confirm", "reject"] as const)("%s persists reviewer without promoting confidence or hiding P0", async action => {
    const ctx = await context(contract("frontend", [], [field("frontend", "points", { type: "int", confidence: 0.5 })]));
    const input = await decision(ctx, action);
    const queue = await submitReview(input);
    expect(queue.items.find(item => item.id === input.decisions[0]!.id)?.status).toBe(action);
    const applied = await applyReviews(ctx);
    expect(applied.frontend.endpoints[0]!.response.fields[0]!.confidence).toBe(0.5);
    expect(applied.frontend.endpoints[0]!.response.fields[0]!.extensions?.["x-human-review"]).toMatchObject({ action, confirmedBy: "human-test" });
    const diff = await diffContracts({ frontend: applied.frontend, backend: ctx.backend, mappingDirectory: path.join(ctx.stateDirectory, "mappings") });
    expect(diff.differences.some(item => item.type === "TYPE_MISMATCH" && item.needsHumanConfirm)).toBe(true);
  });
  it("corrects scalar facts while retaining source evidence and original contract", async () => {
    const frontend = contract("frontend", [], [field("frontend", "points", { type: "int", confidence: 0.5 })]);
    const ctx = await context(frontend);
    const input = await decision(ctx, "correct", "field", { type: "string", desc: "Human verified text" });
    await submitReview(input);
    const applied = await applyReviews(ctx);
    const corrected = applied.frontend.endpoints[0]!.response.fields[0]!;
    expect(corrected.type).toBe("string");
    expect(corrected.evidence).toEqual(frontend.endpoints[0].response.fields[0].evidence);
    expect(corrected.source).toBe("demo-binding");
    expect(frontend.endpoints[0].response.fields[0].type).toBe("int");
  });
  it("marks old decisions stale after source changes", async () => {
    const ctx = await context(contract("frontend", [], [field("frontend", "points", { confidence: 0.5 })]));
    await submitReview(await decision(ctx, "confirm"));
    const { diff: _diff, ...changed } = ctx;
    changed.frontend = structuredClone(changed.frontend);
    changed.frontend.endpoints[0]!.response.fields[0]!.desc = "changed source meaning";
    const queue = await getReviewQueue(changed);
    expect(queue.staleDecisions).toBe(1);
    expect(queue.items[0]!.status).toBe("pending");
    expect((await applyReviews(changed)).frontend.endpoints[0]!.response.fields[0]!.extensions?.["x-human-review"]).toBeUndefined();
  });
  it("rewrites reviewed artifacts without rerunning raw source analysis", async () => {
    const input = await pipelineInput(), outputDirectory = await temporary(), demo = await temporary();
    await writeFile(path.join(demo, "App.vue"), "<template><p>{{ rewards.points }}</p></template>");
    const pipeline = { ...input, prd: { text: "# Synthetic review\nScalar meaning is not specified." }, demo: { path: demo } };
    const first = await runWorkflow({ pipeline, outputDirectory });
    const queue = first.result.review;
    const item = queue.items.find(item => item.kind === "field" && item.side === "frontend")!;
    expect(item).toBeDefined();
    await submitReview({ ...first.result.reviewContext, baseline: queue.baseline, expectedRevision: queue.revision,
      confirmed: true, confirmedBy: "human-test", reason: "checked scalar fact",
      decisions: [{ id: item.id, action: "correct", patch: { desc: "Verified by stage5 reviewer" } }] });
    const next = await runWorkflow({ pipeline, outputDirectory });
    expect(next.result.cache.hits).toEqual(expect.arrayContaining(["prd", "demo", "frontend"]));
    expect(next.result.cache.misses).toEqual(["document1"]);
    expect(next.result.document1).toContain("Verified by stage5 reviewer");
    expect(next.result.document1).not.toContain("human-test");
    expect(next.result.document1).not.toContain("人工审核记录");
    expect(next.result.review.items.find(candidate => candidate.id === item.id)?.status).toBe("correct");
    expect(next.result.reviewContext.frontend).toEqual(first.result.reviewContext.frontend);
    expect(next.document1Diff).toContain("Verified by stage5 reviewer");
    const repeated = await runPipeline(pipeline);
    expect(repeated.cache.misses).toEqual([]);
    expect(repeated.frontend).toEqual(next.result.frontend);
    expect(await readFile(path.join(first.runDirectory, document1Name), "utf8")).toBe(first.result.document1);
  });
  it.each(["baseline", "revision", "unknown", "duplicate", "unconfirmed", "conflicting"])("rejects %s decisions", async mode => {
    const ctx = await context(contract("frontend", [], [field("frontend", "points", { confidence: 0.5 })]));
    const input = await decision(ctx, "confirm");
    if (mode === "baseline") input.baseline = digest("stale");
    if (mode === "revision") input.expectedRevision = digest("stale");
    if (mode === "unknown") input.decisions[0]!.id = digest("unknown");
    if (mode === "duplicate") input.decisions.push(input.decisions[0]!);
    if (mode === "unconfirmed") (input as any).confirmed = false;
    if (mode === "conflicting") {
      await submitReview(input);
      input.expectedRevision = (await getReviewQueue(ctx)).revision;
      input.decisions[0]!.action = "reject";
    }
    await expect(submitReview(input)).rejects.toThrow();
  });
  it("permits repeated identical decisions without adding duplicate records", async () => {
    const ctx = await context(contract("frontend", [], [field("frontend", "points", { confidence: 0.5 })]));
    const input = await decision(ctx, "confirm");
    const first = await submitReview(input);
    const second = await submitReview({ ...input, expectedRevision: first.revision });
    expect(second.revision).toBe(first.revision);
  });
  it("rejects container-to-scalar patches before writing review state", async () => {
    const ctx = await context(contract("frontend", [], [field("frontend", "items", { type: "array", confidence: 0.5,
      items: field("frontend", "$item") })]));
    await expect(submitReview(await decision(ctx, "correct", "field", { type: "string" }))).rejects.toThrow("scalar");
    expect((await getReviewQueue(ctx)).pending).toBeGreaterThan(0);
  });
  it("rejects diff from a different frontend baseline", async () => {
    const ctx = await context();
    ctx.frontend.endpoints[0]!.name = "changed";
    await expect(getReviewQueue(ctx)).rejects.toThrow("baselines");
  });
});

describe("offline privacy and explicit notifications", () => {
  it.each(["1", "true"])("environment %s blocks atomic URL readers before DNS", async value => {
    vi.stubEnv("MCP_OFFLINE", value);
    await expect(readPublicTextUrl("https://example.com/private-prd")).rejects.toThrow("offline privacy");
  });
  it("offline context cannot be downgraded by nested operations", async () => {
    await withOffline(true, async () => {
      expect(offlineMode()).toBe(true);
      await expect(withOffline(false, () => readPublicTextUrl("https://example.com"))).rejects.toThrow("disabled");
    });
    expect(offlineMode()).toBe(false);
  });
  it("isolates overlapping async policies", async () => {
    expect(await Promise.all([withOffline(true, async () => { await Promise.resolve(); return offlineMode(); }),
      withOffline(false, async () => { await Promise.resolve(); return offlineMode(); })])).toEqual([true, false]);
  });
  it("invalid environment fails closed", () => {
    vi.stubEnv("MCP_OFFLINE", "perhaps");
    expect(() => requireNetwork()).toThrow("MCP_OFFLINE");
  });
  it("reports inherited offline policy even when the local option is false", async () => {
    const input = await pipelineInput();
    const result = await withPipelineOffline(true, () => runPipeline({ ...input, offline: false }));
    expect(result.offline).toBe(true);
  });
  it.each(["prd", "requirements"])("pipeline default offline rejects %s URL", async source => {
    const input: any = await pipelineInput();
    if (source === "prd") input.prd = { url: "https://example.com/prd" };
    if (source === "requirements") { delete input.prd; input.requirements = { url: "https://example.com/requirements" }; }
    await expect(runPipeline(input)).rejects.toThrow("offline privacy");
  });
  it("blocks notification in offline mode without making fetch calls", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(notify({ kind: "github", repository: "org/repo", pullRequest: 1 }, "secret",
      { confirmed: true, offline: true })).rejects.toThrow("offline privacy");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("requires explicit external-send confirmation", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(notify({ kind: "github", repository: "org/repo", pullRequest: 1 }, "test",
      { confirmed: false, offline: false })).rejects.toThrow("explicit confirmation");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("sends a bounded GitHub PR comment with no redirect or retries", async () => {
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 201 }));
    expect(await notify({ kind: "github", repository: "org/repo", pullRequest: 42 }, "document diff",
      { confirmed: true, offline: false })).toEqual({ sent: true });
    expect(fetch).toHaveBeenCalledWith("https://api.github.com/repos/org/repo/issues/42/comments",
      expect.objectContaining({ method: "POST", redirect: "error", body: '{"body":"document diff"}' }));
  });
  it.each(["http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x", "https://example.com/cgi-bin/webhook/send?key=x"])("rejects nonofficial webhook %s", async url => {
    vi.stubEnv("WECOM_WEBHOOK_URL", url);
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(notify({ kind: "wecom" }, "test", { confirmed: true, offline: false })).rejects.toThrow("official");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("checks WeCom application-level acknowledgement", async () => {
    vi.stubEnv("WECOM_WEBHOOK_URL", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"errcode":93000}'));
    await expect(notify({ kind: "wecom" }, "test", { confirmed: true, offline: false })).rejects.toThrow("acknowledge");
  });
  it("persists successful deliveries, skips repeats and never stores credentials", async () => {
    vi.stubEnv("GITHUB_TOKEN", "private-delivery-token");
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 201 }));
    const input = await pipelineInput(), result = await runPipeline(input);
    const target = { kind: "github", repository: "org/repo", pullRequest: 1 };
    const options = { stateDirectory: input.stateDirectory, confirmed: true, offline: false };
    expect(await notifyWorkflow(target, result, options)).toEqual({ sent: true, unchanged: false });
    expect(await notifyWorkflow(target, result, options)).toEqual({ sent: false, unchanged: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    const folder = path.join(input.stateDirectory, "deliveries"), files = await readdir(folder);
    expect(files).toHaveLength(1);
    expect(await readFile(path.join(folder, files[0]!), "utf8")).not.toContain("private-delivery-token");
  });
  it("retries only on a new explicit run and diffs against the last successful delivery", async () => {
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 201 }));
    const input = await pipelineInput(), result = await runPipeline(input);
    const target = { kind: "github", repository: "org/repo", pullRequest: 2 };
    const options = { stateDirectory: input.stateDirectory, confirmed: true, offline: false };
    await notifyWorkflow(target, { ...result, document1: "old document\n" }, options);
    fetch.mockRejectedValueOnce(new Error("uncertain network failure"));
    const updated = { ...result, document1: "new document\n" };
    await expect(notifyWorkflow(target, updated, options)).rejects.toThrow("no automatic retry");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await notifyWorkflow(target, updated, options)).toEqual({ sent: true, unchanged: false });
    const request = JSON.parse(fetch.mock.calls[2]![1]!.body as string);
    expect(request.body).toContain("-old document");
    expect(request.body).toContain("+new document");
    expect(await notifyWorkflow(target, updated, options)).toEqual({ sent: false, unchanged: true });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("blocks workflow delivery before local state or network activity in offline mode", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const input = await pipelineInput(), result = await runPipeline(input);
    await expect(notifyWorkflow({ kind: "wecom" }, result,
      { stateDirectory: input.stateDirectory, confirmed: true, offline: true })).rejects.toThrow("offline privacy");
    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(input.stateDirectory)).not.toContain("deliveries");
  });
  it("serializes concurrent identical deliveries", async () => {
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 201 }));
    const input = await pipelineInput(), result = await runPipeline(input);
    const values = await Promise.all(Array.from({ length: 3 }, () => notifyWorkflow(
      { kind: "github", repository: "org/repo", pullRequest: 3 }, result,
      { stateDirectory: input.stateDirectory, confirmed: true, offline: false })));
    expect(values.filter(value => value.sent)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("evaluation regression gates", () => {
  async function measurement() {
    const { frontend, backend } = scenarios().mixed;
    const diff = await diffContracts({ frontend, backend, mappingDirectory: await temporary() });
    return { frontend, diff, metrics: evaluate(frontend, frontend, diff, diff) };
  }
  it("computes exact matched endpoint/field facts and independent P0 keys", async () => {
    const { metrics } = await measurement();
    expect(metrics).toMatchObject({ recall: 1, precision: 1, hallucinations: 0, p0Misses: 0 });
    expect(metrics.expected).toBeGreaterThan(10);
  });
  it("counts hallucinated fields and lower precision", async () => {
    const { frontend, diff } = await measurement();
    const actual = structuredClone(frontend);
    actual.endpoints[0].response.fields.push(field("frontend", "invented"));
    const metrics = evaluate(actual, frontend, diff, diff);
    expect(metrics.hallucinations).toBe(1);
    expect(metrics.precision).toBeLessThan(1);
  });
  it("counts wrong type as incorrect fact, not fabricated field path", async () => {
    const { frontend, diff } = await measurement();
    const actual = structuredClone(frontend);
    actual.endpoints[0].response.fields[0].type = "boolean";
    const metrics = evaluate(actual, frontend, diff, diff);
    expect(metrics.recall).toBeLessThan(1);
    expect(metrics.precision).toBeLessThan(1);
    expect(metrics.hallucinations).toBe(0);
  });
  it("treats downgrading confirmed P0 into review as a missed P0", async () => {
    const { frontend, diff } = await measurement();
    const actualDiff = structuredClone(diff);
    actualDiff.differences.find(item => item.severity === "P0" && !item.needsHumanConfirm)!.needsHumanConfirm = true;
    expect(evaluate(frontend, frontend, actualDiff, diff).p0Misses).toBe(1);
  });
  it.each(["recall", "precision", "hallucinations", "p0Misses"] as const)("blocks %s regression", async metric => {
    const { metrics } = await measurement();
    const actual = { ...metrics, [metric]: ["recall", "precision"].includes(metric) ? 0.99 : 1 };
    expect(regressions(actual, metrics)).toContain(metric);
  });
  it("aggregates by fact counts rather than an unweighted case average", () => {
    const result = aggregate([
      { recall: 1, precision: 1, hallucinations: 0, p0Misses: 0, truePositives: 9, predicted: 9, expected: 9 },
      { recall: 0, precision: 0, hallucinations: 1, p0Misses: 1, truePositives: 0, predicted: 1, expected: 1 },
    ]);
    expect(result.recall).toBe(0.9);
    expect(result.precision).toBe(0.9);
    expect(result.p0Misses).toBe(1);
  });
});
