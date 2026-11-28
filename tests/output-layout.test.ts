import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runWorkflow } from "../packages/workflow-core/src/workflow.js";
import { ANALYSIS_DIRECTORY, ANALYSIS_FILES } from "../packages/workflow-core/src/layout.js";

const pipeline = {
  project: "布局检查",
  feature: "设置",
  requirements: { text: "# 设置\n\n## 查询配置\n\n- 展示当前配置。\n\n## 保存配置\n\n- 提交配置。" },
  offline: true,
};

describe("output layout lifecycle", () => {
  it("creates the feature folder first and keeps only reusable analysis files", async () => {
    const outputDirectory = await mkdtemp(path.join(os.tmpdir(), "req2spec-layout-"));
    try {
      const first = await runWorkflow({ pipeline, outputDirectory });
      expect((await readdir(first.featureDirectory)).sort())
        .toEqual([ANALYSIS_DIRECTORY, "设置前端接口需求说明书.md"].sort());
      expect((await readdir(first.analysisDirectory)).sort()).toEqual([
        ...ANALYSIS_FILES, "latest.json", "runs", "state",
      ].sort());
      // Review and runtime records are state, not analysis; the change patch stays in immutable history.
      expect(await readdir(path.join(first.analysisDirectory, "state")))
        .toEqual(expect.arrayContaining(["review-context.json", "review-queue.json", "run.json"]));
      expect(await readdir(first.analysisDirectory)).not.toContain("document1.diff");
      // A first publication has no previous document, so the patch states that instead of replaying the whole file.
      expect(await readFile(path.join(first.runDirectory, ANALYSIS_DIRECTORY, "document1.diff"), "utf8"))
        .toBe("# 首次发布，无历史版本可比较\n");
      expect(first.analysisFiles).toHaveLength(5);
      for (const file of first.analysisFiles) expect((await readFile(file, "utf8")).length).toBeGreaterThan(0);
      expect(JSON.parse(await readFile(first.reviewQueueFile, "utf8")).project).toBe(pipeline.project);
      const manifest = JSON.parse(await readFile(first.latestFile, "utf8")) as { files: string[] };
      expect(manifest.files).toContain(`${ANALYSIS_DIRECTORY}/analysis-quality.json`);
      expect(manifest.files).toContain(`${ANALYSIS_DIRECTORY}/state/review-queue.json`);
      expect(manifest.files).not.toContain(`${ANALYSIS_DIRECTORY}/document1.diff`);
      expect(manifest.files).not.toContain(`${ANALYSIS_DIRECTORY}/latest.json`);
    } finally {
      const resolved = path.resolve(outputDirectory);
      if (path.dirname(resolved) === path.resolve(os.tmpdir())) await rm(resolved, { recursive: true, force: true });
    }
  });

  it("removes manifest-tracked leftovers while keeping user files and history", async () => {
    const outputDirectory = await mkdtemp(path.join(os.tmpdir(), "req2spec-layout-"));
    try {
      const first = await runWorkflow({ pipeline, outputDirectory });
      const legacy = [`${ANALYSIS_DIRECTORY}/run.json`, `${ANALYSIS_DIRECTORY}/review-context.json`,
        `${ANALYSIS_DIRECTORY}/document1.diff`, "设置前后端契约差异报告.md"];
      for (const name of legacy) await writeFile(path.join(first.featureDirectory, name), "legacy");
      await writeFile(path.join(first.analysisDirectory, "user-audit.md"), "user file");
      const manifest = JSON.parse(await readFile(first.latestFile, "utf8"));
      await writeFile(first.latestFile, JSON.stringify({ ...manifest, files: [...manifest.files, ...legacy] }));
      const run = await runWorkflow({ pipeline, outputDirectory });
      expect(run.result.publication?.removedLegacyFiles)
        .toEqual(legacy.map(name => path.join(first.featureDirectory, name)));
      expect(await readdir(run.analysisDirectory)).not.toContain("run.json");
      expect(await readdir(run.featureDirectory)).not.toContain("设置前后端契约差异报告.md");
      expect(await readFile(path.join(first.analysisDirectory, "user-audit.md"), "utf8")).toBe("user file");
      // The change patch stays inside the immutable history, never at the analysis root.
      expect(await readdir(path.join(run.runDirectory, ANALYSIS_DIRECTORY))).toContain("document1.diff");
      const clean = JSON.parse(await readFile(run.latestFile, "utf8")) as { files: string[] };
      expect(clean.files).toEqual(manifest.files.filter((name: string) => !legacy.includes(name)));
      expect(run.result.publication?.document1.status).toBe("unchanged");
    } finally {
      const resolved = path.resolve(outputDirectory);
      if (path.dirname(resolved) === path.resolve(os.tmpdir())) await rm(resolved, { recursive: true, force: true });
    }
  });
});
