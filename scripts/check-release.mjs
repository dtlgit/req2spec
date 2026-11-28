import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { zipSync, strToU8 } from "fflate";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { projectFeatureFolder } from "../packages/workflow-core/dist/layout.js";

const root = path.resolve(import.meta.dirname, "..");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run via npm run release:check");
const directory = await mkdtemp(path.join(os.tmpdir(), "req2spec-release-"));
function npm(args, cwd = directory) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd, encoding: "utf8", timeout: 180_000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, npm_config_ignore_scripts: "true" },
  });
  if (result.status !== 0) throw new Error(`npm ${args[0]} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}
try {
  const listing = JSON.parse(npm(["pack", "--ignore-scripts", "--json", "--pack-destination", directory], root));
  const packed = Array.isArray(listing) ? listing[0] : Object.values(listing)[0];
  if (!packed.files.some(file => file.path === "release/cli.mjs")) throw new Error("Missing npx entry");
  for (const file of ["AGENT.md", "README.md", "templates/frontend-confirmation.v0.1.md",
    "skills/interface-contract-analysis/SKILL.md", "schemas/field-audit.v0.1.schema.json",
    "schemas/analysis-quality.v0.1.schema.json",
    "examples/mcp-client.stdio.json"]) {
    if (!packed.files.some(entry => entry.path === file)) throw new Error(`Missing project guidance: ${file}`);
  }
  if (packed.files.some(file => /^(packages|golden|\.req2spec)\//.test(file.path))) throw new Error("Private workspace/source/state leaked into package");
  await writeFile(path.join(directory, "package.json"), '{"name":"clean-release-check","private":true,"type":"module"}\n');
  npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", path.join(directory, packed.filename)]);
  npm(["audit", "--omit=dev"]);
  const installed = JSON.parse(await readFile(path.join(directory, "node_modules/req2spec/package.json"), "utf8"));
  if (Object.keys(installed.dependencies).some(name => name.startsWith("@req2spec/"))) throw new Error("Unpublished workspace dependency in release");
  const help = npm(["exec", "--offline", "--", "req2spec", "--help"]);
  if (!help.includes("req2spec run")) throw new Error("Offline npx help failed");
  const packageHelp = npm(["exec", "--offline", "--", "req2spec", "--help"]);
  if (!packageHelp.includes("req2spec run")) throw new Error("Documented package-name npx entry failed");
  await cp(path.join(root, "fixtures/reference/case-01-sign"), path.join(directory, "sample"), { recursive: true });
  await writeFile(path.join(directory, "config.json"), JSON.stringify({
    pipeline: { project: "synthetic-installed-smoke", feature: "签到", prd: { path: "sample/prd.md" }, demo: { path: "sample/demo" },
      offline: true }, outputDirectory: "req2spec-output",
  }));
  const run = npm(["exec", "--offline", "--", "req2spec", "run", "--config", "config.json", "--offline"]);
  if (!run.includes("outputDirectory")) throw new Error("Installed offline pipeline failed");
  const outputs = JSON.parse(run);
  const latest = JSON.parse(await readFile(outputs.latestFile, "utf8"));
  const result = JSON.parse(await readFile(path.join(outputs.analysisDirectory, latest.runDirectory, "分析文件", "state", "run.json"), "utf8"));
  if (outputs.featureDirectory !== path.join(directory, "req2spec-output", projectFeatureFolder("synthetic-installed-smoke", "签到")) ||
    outputs.projectDirectory !== outputs.featureDirectory ||
    outputs.finalDirectory !== outputs.featureDirectory ||
    path.dirname(outputs.document1File) !== outputs.featureDirectory ||
    outputs.document2File !== undefined ||
    path.basename(outputs.document1File) !== "签到前端接口需求说明书.md") throw new Error("Installed single-document layout mismatch");
  const quality = JSON.parse(await readFile(outputs.qualityFile, "utf8"));
  if (quality.status !== "draft" || quality.summary.accuracyClaim !== "not-measured") throw new Error("Installed quality audit missing");
  if ((await readdir(outputs.featureDirectory)).includes("最终产物")) throw new Error("Installed pipeline created a legacy final folder");
  const analysisEntries = await readdir(outputs.analysisDirectory);
  for (const name of ["frontend.contract.json", "api-inventory.json", "coverage.json", "field-audit.json",
    "analysis-quality.json", "latest.json", "state", "runs"]) {
    if (!analysisEntries.includes(name)) throw new Error(`Installed analysis layout is missing ${name}`);
  }
  if (analysisEntries.some(name => ["document1.diff", "run.json", "review-context.json", "review-queue.json"].includes(name))) {
    throw new Error("Installed analysis root kept transient or state files");
  }
  if (await readFile(outputs.document1File, "utf8") !== await readFile(path.join(outputs.runDirectory, path.basename(outputs.document1File)), "utf8")) {
    throw new Error("Installed final document differs from its committed snapshot");
  }
  if (!result.offline || !result.withinFiveMinutes) throw new Error("Privacy/performance smoke gate failed");
  await writeFile(path.join(directory, "needs.docx"), zipSync({
    "word/document.xml": strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>查询订单列表</w:t></w:r></w:p>
      <w:p><w:r><w:t>展示订单列表。</w:t></w:r></w:p>
    </w:body></w:document>`),
  }));
  await writeFile(path.join(directory, "requirements-config.json"), JSON.stringify({
    pipeline: { project: "installed-requirements", feature: "订单", requirements: { path: "needs.docx" }, offline: true },
    outputDirectory: "req2spec-output",
  }));
  const requirementsRun = JSON.parse(npm(["exec", "--offline", "--", "req2spec", "run",
    "--config", "requirements-config.json", "--offline"]));
  const requirementsReport = await readFile(requirementsRun.document1File, "utf8");
  if (!requirementsReport.includes("查询订单列表") || !requirementsReport.includes("依据：需求材料（未取得实现证据）") ||
    !requirementsReport.includes("needs.docx:段落")) throw new Error("Installed DOCX / requirements-only pipeline failed");
  const client = new Client({ name: "release-smoke", version: "0.1.0" });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [npmCli, "exec", "--offline", "--", "req2spec", "--offline"], cwd: directory, stderr: "pipe" });
  transport.stderr?.on("data", () => {});
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    if (tools.tools.length !== 9 || !tools.tools.some(tool => tool.name === "read_analysis")) throw new Error("Packaged MCP tool registry is incomplete");
    if (tools.tools.some(tool => ["ingest_api_doc", "diff_contracts", "render_diff_md", "confirm_mapping"].includes(tool.name))) {
      throw new Error("Packaged MCP still exposes removed comparison tools");
    }
    const readTool = tools.tools.find(tool => tool.name === "read_analysis");
    if (!readTool.inputSchema.properties?.view?.enum?.includes("field-audit")) throw new Error("Packaged field audit view is missing");
    if (!readTool.inputSchema.properties?.view?.enum?.includes("quality")) throw new Error("Packaged quality view is missing");
    if (!tools.tools.find(tool => tool.name === "build_contract").description?.includes("dataNeeds") ||
      !tools.tools.find(tool => tool.name === "render_contract_md").description?.includes("structure is frozen")) {
      throw new Error("Packaged field checklist or frozen-format guidance is missing");
    }
    const echo = await client.callTool({ name: "echo", arguments: { message: "release-check" } });
    if (echo.isError || echo.structuredContent?.message !== "release-check") throw new Error("Packaged stdio call failed");
    const blocked = await client.callTool({ name: "ingest_prd", arguments: { source: { url: "https://example.com/secret" } } });
    if (!blocked.isError || !blocked.structuredContent?.error?.message?.includes("offline privacy")) throw new Error("Packaged atomic tool bypassed offline policy");
    const strict = await client.callTool({ name: "run_pipeline", arguments: { project: "strict-release",
      requirements: { text: "## 查询订单列表\n展示订单列表。" }, qualityMode: "strict", outputDirectory: path.join(directory, "strict-output") } });
    if (!strict.isError || !strict.structuredContent?.error?.message?.includes("Quality gate blocked")) throw new Error("Packaged strict mode published unchecked output");
  } finally { await client.close(); }
  console.log(JSON.stringify({ package: packed.filename, bytes: packed.size, files: packed.files.length,
    installedOfflineNpx: true, installedProductionAudit: true, stdioTools: 9, pipelineMs: result.durationMs, stateLeaked: false }, null, 2));
} finally {
  const target = path.resolve(directory);
  if (path.dirname(target) !== path.resolve(os.tmpdir()) || !path.basename(target).startsWith("req2spec-release-")) throw new Error("Unsafe release cleanup");
  await rm(target, { recursive: true, force: true });
}
