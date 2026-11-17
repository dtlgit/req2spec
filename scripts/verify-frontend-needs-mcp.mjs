import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = path.join(root, "fixtures/stage-2/product-crud");
const temporary = await mkdtemp(path.join(os.tmpdir(), "frontend-needs-"));
const output = path.join(temporary, "output");
const client = new Client({ name: "frontend-needs-verification", version: "0.1.0" });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [path.join(root, "packages/mcp-server/dist/index.js"), "--offline"], stderr: "pipe",
  env: { MCP_CONTEXT_MODE: "full", MCP_ARTIFACT_DIRECTORY: path.join(temporary, "artifacts") } });
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  assert.notEqual(result.isError, true, JSON.stringify(result.structuredContent));
  assert.ok(result.structuredContent?.traceId);
  return result.structuredContent;
}
try {
  await client.connect(transport);
  assert.equal((await call("echo", { message: "frontend-needs" })).message, "frontend-needs");
  assert.ok((await client.listTools()).tools.find(tool => tool.name === "run_pipeline"));
  const args = { project: "产品平台", feature: "产品管理", prd: { path: path.join(fixture, "prd.md") },
    demo: { path: path.join(fixture, "demo") }, generatedAt: "2026-11-04T00:00:00Z", outputDirectory: output, offline: true };
  const existingFeatureFiles = await readdir(path.join(output, `${args.project}-${args.feature}`)).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const first = (await call("run_pipeline", args)).pipeline;
  assert.equal(first.frontend.endpoints.length, 5);
  assert.equal(first.document1.split("\n")[0], "# 产品管理前端接口需求说明书 v0.1");
  assert.equal(first.outputs.projectDirectory, first.outputs.featureDirectory);
  assert.equal(first.outputs.featureDirectory, path.join(output, `${args.project}-${args.feature}`));
  assert.equal(first.outputs.outputRootDirectory, output);
  assert.equal(first.publication.document1.file, first.outputs.document1File);
  assert.equal(first.outputs.finalDirectory, first.outputs.featureDirectory);
  assert.equal(path.dirname(first.outputs.document1File), first.outputs.featureDirectory);
  assert.equal(path.basename(first.outputs.document1File), "产品管理前端接口需求说明书.md");
  const options = first.frontend.endpoints.find(endpoint => endpoint.name === "查询产品筛选项");
  assert.deepEqual(options.request.fields.map(field => field.name), ["account_id"]);
  assert.match(first.document1, /菜单1 · 产品选择框/);
  assert.doesNotMatch(first.document1, /全局契约约定|人工审核记录|待前端审核|附录|前端假设/);
  assert.match(first.document1, /\*\*业务依据\*\*/);
  assert.match(first.document1, /\*\*使用位置\*\*/);
  assert.match(first.document1, /\*\*请求方式\*\*：GET（建议，待后端确认）/);
  assert.match(first.document1, /\*\*请求方式\*\*：POST（建议，待后端确认）/);
  assert.match(first.document1, /\*\*请求格式\*\*：URL 查询参数（query）/);
  assert.match(first.document1, /Content-Type: application\/json（待后端确认）/);
  assert.match(first.document1, /非 JSON 请求体/);
  assert.equal((first.document1.match(/\*\*请求方式\*\*/g) ?? []).length, 5);
  assert.equal((first.document1.match(/\*\*请求格式\*\*/g) ?? []).length, 5);
  assert.match(first.document1, /### EP-\d+ 查询产品筛选项[\s\S]*?\| 查询需求 \| 作用：菜单1产品选择框/);
  assert.equal(first.document2, undefined);
  assert.equal(first.quality.status, "draft");
  assert.equal(first.quality.summary.accuracyClaim, "not-measured");
  assert.deepEqual(JSON.parse(await readFile(first.outputs.qualityFile, "utf8")), first.quality);
  assert.deepEqual(JSON.parse(await readFile(first.outputs.fieldAuditFile, "utf8")), first.fieldAudit);
  const warm = (await call("run_pipeline", { ...args, ...first.publication.updateTarget })).pipeline;
  assert.deepEqual(warm.cache.misses, []);
  assert.equal(warm.document1, first.document1);
  assert.equal(warm.outputs.runDirectory, first.outputs.runDirectory);
  assert.equal(warm.outputs.document1File, first.outputs.document1File);
  assert.equal(warm.publication.document1.status, "unchanged");
  const currentFiles = ["分析文件", "产品管理前端接口需求说明书.md"];
  assert.deepEqual((await readdir(first.outputs.featureDirectory)).sort(), [...new Set([...existingFeatureFiles, ...currentFiles])].sort());
  assert.deepEqual((await readdir(first.outputs.runDirectory)).sort(), [...currentFiles, "manifest.json"].sort());
  assert.equal(await readFile(first.outputs.document1File, "utf8"), first.document1);
  console.log(JSON.stringify({ transport: "fresh stdio MCP", endpoints: first.frontend.endpoints.map(endpoint => ({
    name: endpoint.name, operation: endpoint.extensions["x-operation"], purpose: endpoint.extensions["x-purpose"],
  })), quality: first.quality.summary, warmCacheMisses: warm.cache.misses,
    publication: warm.publication, temporaryOutputs: true }, null, 2));
} finally {
  await client.close();
  const resolved = path.resolve(temporary);
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith("frontend-needs-")) {
    throw new Error("Unsafe verification cleanup");
  }
  await rm(resolved, { recursive: true, force: true });
}
