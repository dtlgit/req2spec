import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "../packages/analysis-core/src/index.js";
import { ANALYSIS_DIRECTORY, projectFeatureFolder } from "../packages/workflow-core/src/layout.js";

const exec = promisify(execFile);
const cli = path.resolve("packages/mcp-server/dist/cli.js");
const folders: string[] = [];
const children: { process: ChildProcess; closed: Promise<unknown> }[] = [];
async function setup() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "stage5-cli-"));
  folders.push(directory);
  const config = path.join(directory, "config.json");
  await writeFile(config, JSON.stringify({
    pipeline: {
      project: "synthetic-cli",
      feature: "签到",
      prd: { path: path.resolve("fixtures/reference/case-01-sign/prd.md") },
      demo: { path: path.resolve("fixtures/reference/case-01-sign/demo") },
      stateDirectory: "state",
    },
    outputDirectory: "output",
  }));
  return { directory, config };
}
function run(args: string[]) {
  return exec(process.execPath, [cli, ...args], { cwd: os.tmpdir(), timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
}
async function snapshot(directory: string) {
  const analysis = path.join(directory, "output", projectFeatureFolder("synthetic-cli", "签到"), ANALYSIS_DIRECTORY);
  const latest = JSON.parse(await readFile(path.join(analysis, "latest.json"), "utf8"));
  return path.join(analysis, latest.runDirectory);
}
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.process.exitCode === null && child.process.signalCode === null) child.process.kill("SIGTERM");
    await child.closed;
  }
  for (const directory of folders.splice(0)) {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("stage5-cli-")) throw new Error("Unsafe CLI test cleanup");
    await rm(directory, { recursive: true, force: true });
  }
});

describe("stage5 CLI integration", () => {
  it("runs a relative multi-source requirements-only config", async () => {
    const { directory, config } = await setup();
    await writeFile(path.join(directory, "needs.md"), "## 查询订单列表\n展示订单列表。");
    await writeFile(config, JSON.stringify({ pipeline: {
      project: "synthetic-cli", feature: "签到",
      requirements: { sources: [{ path: "./needs.md" }, { text: "## 导出订单\n导出列表。", fileName: "补充.md" }] },
    }, outputDirectory: "output" }));
    const result = JSON.parse((await run(["run", "--config", config, "--offline"])).stdout);
    const report = await readFile(result.document1File, "utf8");
    expect(report).toContain("未提供 Demo");
    expect(report).toContain("查询订单列表");
    expect(report).toContain("导出订单");
    expect(report).toContain(path.join(directory, "needs.md").replaceAll("\\", "/"));
    expect(result.publication.document1.status).toBe("created");
  });
  it("resolves config paths from the config file and rewrites batch human reviews", async () => {
    const { directory, config } = await setup();
    const first = JSON.parse((await run(["run", "--config", config, "--offline"])).stdout);
    expect(first.projectDirectory).toBe(first.featureDirectory);
    expect(first.outputDirectory).toBe(path.join(directory, "output", projectFeatureFolder("synthetic-cli", "签到")));
    expect(path.basename(first.document1File)).toBe("签到前端接口需求说明书.md");
    expect(path.dirname(first.document1File)).toBe(first.featureDirectory);
    expect(first.finalDirectory).toBe(first.featureDirectory);
    expect((await readdir(first.featureDirectory)).sort()).toEqual([ANALYSIS_DIRECTORY, "签到前端接口需求说明书.md"].sort());
    expect(first.runDirectory).toBe(await snapshot(directory));
    expect(first.cache.misses).toContain("frontend");
    const queue = JSON.parse(await readFile(path.join(first.analysisDirectory, "review-queue.json"), "utf8"));
    expect(queue.items.length).toBeGreaterThan(0);
    const decisions = path.join(directory, "decisions.json");
    await writeFile(decisions, JSON.stringify([{ id: queue.items[0].id, action: "confirm" }]));
    const submitted = JSON.parse((await run(["review", "--context", path.join(first.analysisDirectory, "review-context.json"),
      "--decisions", decisions, "--by", "cli-human", "--reason", "Reviewed source evidence"])).stdout);
    expect(submitted.items[0].status).toBe("confirm");
    const repeated = JSON.parse((await run(["run", "--config", config, "--offline"])).stdout);
    expect(repeated.cache.hits).toEqual(expect.arrayContaining(["prd", "demo", "frontend"]));
    expect(await readFile(repeated.document1File, "utf8")).not.toContain("cli-human");
    const reviewed = JSON.parse(await readFile(path.join(repeated.analysisDirectory, "review-queue.json"), "utf8"));
    expect(reviewed.items.find((item: { id: string }) => item.id === queue.items[0].id).confirmedBy).toBe("cli-human");
    expect(await readFile(path.join(first.runDirectory, "签到前端接口需求说明书.md"), "utf8")).not.toContain("cli-human");
    expect(JSON.parse(await readFile(path.join(repeated.analysisDirectory, "run.json"), "utf8")).offline).toBe(true);
  });
  it("rejects unknown or duplicate options and implicit notification", async () => {
    const { config } = await setup();
    await expect(run(["run", "--config", config, "--unknown"])).rejects.toThrow("Unknown/duplicate option");
    await expect(run(["run", "--config", config, "--offline", "--offline"])).rejects.toThrow("Unknown/duplicate option");
    await expect(run(["run", "--config", config, "--notify"])).rejects.toThrow("Notification needs");
    await expect(run(["watch", "--config", config, "--interval", "50"])).rejects.toThrow("Watch interval");
  });
  it("resolves the existing feature target relative to config and updates the original document", async () => {
    const { directory, config } = await setup();
    const first = JSON.parse((await run(["run", "--config", config, "--offline"])).stdout);
    expect(first.outputRootDirectory).toBe(path.join(directory, "output"));
    expect(first.publication.document1.status).toBe("created");
    const before = await readFile(first.document1File, "utf8");
    const parsed = JSON.parse(await readFile(config, "utf8"));
    parsed.pipeline.existingFeatureDirectory = path.relative(directory, first.featureDirectory);
    parsed.pipeline.prd = { text: "# Changed PRD\n## Additional flow" };
    delete parsed.pipeline.feature;
    parsed.outputDirectory = "unused-new-root";
    await writeFile(config, JSON.stringify(parsed));
    const next = JSON.parse((await run(["run", "--config", config, "--offline"])).stdout);
    expect(next.document1File).toBe(first.document1File);
    expect(next.outputRootDirectory).toBe(first.outputRootDirectory);
    expect(next.stateDirectory).toBe(first.stateDirectory);
    expect(next.publication.document1.status).toBe("updated");
    expect(await readdir(directory)).not.toContain("unused-new-root");
    expect(await readFile(first.document1File, "utf8")).not.toBe(before);
    expect(await readFile(path.join(first.runDirectory, "签到前端接口需求说明书.md"), "utf8")).toBe(before);
    const warm = JSON.parse((await run(["run", "--config", config, "--offline"])).stdout);
    expect(warm.publication.document1.status).toBe("unchanged");
  });
  it("fails closed on URL input under the global offline environment", async () => {
    const { config } = await setup();
    const parsed = JSON.parse(await readFile(config, "utf8"));
    parsed.pipeline.prd = { url: "https://example.com/private-prd" };
    parsed.pipeline.offline = false;
    await writeFile(config, JSON.stringify(parsed));
    await expect(exec(process.execPath, [cli, "run", "--config", config], {
      timeout: 15_000, env: { ...process.env, MCP_OFFLINE: "1" },
    })).rejects.toThrow("offline privacy");
  });
  it("watches source changes, reuses unchanged stages and stops without active writers", async () => {
    const { directory, config } = await setup();
    const prd = path.join(directory, "prd.md");
    await writeFile(prd, await readFile(path.resolve("fixtures/reference/case-01-sign/prd.md"), "utf8"));
    const parsed = JSON.parse(await readFile(config, "utf8"));
    parsed.pipeline.prd.path = "prd.md";
    await writeFile(config, JSON.stringify(parsed));
    const child = spawn(process.execPath, [cli, "watch", "--config", config, "--offline", "--interval", "1000"],
      { cwd: os.tmpdir(), stdio: ["ignore", "pipe", "pipe"] });
    const closed = new Promise((resolve, reject) => { child.once("close", resolve); child.once("error", reject); });
    children.push({ process: child, closed });
    let stdout = "", stderr = "";
    child.stdout!.on("data", data => { stdout += data.toString(); });
    child.stderr!.on("data", data => { stderr += data.toString(); });
    const lines = () => stdout.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
    await vi.waitFor(() => expect(lines().length).toBeGreaterThanOrEqual(2), { timeout: 10_000, interval: 50 });
    expect(lines()[1].cache.misses).toEqual([]);
    const count = lines().length;
    await writeFile(prd, "# Changed PRD\n## Revised review flow");
    await vi.waitFor(() => expect(lines().slice(count).some(line => line.cache.misses.includes("prd"))).toBe(true),
      { timeout: 10_000, interval: 50 });
    const changed = lines().slice(count).find(line => line.cache.misses.includes("prd"));
    expect(changed.cache.hits).toContain("demo");
    expect(changed.cache.misses).toContain("frontend");
    child.kill("SIGINT");
    await closed;
    expect(stderr).toBe("");
    const cache = await readdir(path.join(directory, "state/cache"));
    expect(cache.some(file => file.endsWith(".lock") || file.endsWith(".tmp"))).toBe(false);
    const run = await snapshot(directory);
    const markdown = await readFile(path.join(run, "签到前端接口需求说明书.md"), "utf8");
    const coverage = JSON.parse(await readFile(path.join(run, "分析文件/coverage.json"), "utf8"));
    expect(coverage.prdHash).toBe(sha256("# Changed PRD\n## Revised review flow"));
    expect(markdown).not.toContain("sha256:");
    expect(markdown).not.toContain("Revised review flow");
  });
});
