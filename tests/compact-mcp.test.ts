import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../packages/mcp-server/src/logger.js";
import { startHttpServer } from "../packages/mcp-server/src/http.js";

const requirements = `# 账户
## 新增账户
用户在账户页点击新增按钮，提交 account_id，展示新增结果。
### 请求参数
| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| account_id | string | 是 | 账户标识 |
### 响应参数
| 参数 | 类型 | 必返 | 说明 |
|---|---|---|---|
| success | boolean | 是 | 新增结果 |
## 查询账户
用户在账户页查看列表。`;

type Body = Record<string, any>;
async function call(client: Client, name: string, args: Body, error = false): Promise<Body> {
  const response = await client.callTool({ name, arguments: args });
  const detail = response.isError === true
    ? ` unexpected error: ${JSON.stringify(response.structuredContent ?? response.content).slice(0, 400)}` : "";
  expect(response.isError === true, `${name}${detail}`).toBe(error);
  expect(response.structuredContent).toBeDefined();
  return response.structuredContent as Body;
}
async function readAll(client: Client, ref: string, view: string, extra: Body = {}) {
  let offset = 0, text = "", count = 0;
  do {
    const page = (await call(client, "read_analysis", { ref, view, offset, limit: 256, ...extra })).result;
    expect(page.offset).toBe(offset);
    text += page.text;
    count++;
    if (page.nextOffset === null) {
      expect(text.length).toBe(page.totalChars);
      return { text, count, matchedRecords: page.matchedRecords };
    }
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  } while (count < 1000);
  throw new Error("Pagination did not finish");
}
async function workflow(client: Client, directory: string) {
  const tools = (await client.listTools()).tools;
  expect(tools).toHaveLength(9);
  for (const name of ["ingest_api_doc", "diff_contracts", "render_diff_md", "confirm_mapping"]) {
    expect(tools.some(tool => tool.name === name)).toBe(false);
    expect((await call(client, name, {}, true)).error.errorCode).toBe("TOOL_NOT_FOUND");
  }
  expect((tools.find(tool => tool.name === "build_contract")?.inputSchema as Body).properties.prd).toBeUndefined();
  const inputFile = path.join(directory, "requirements.md");
  await writeFile(inputFile, requirements, "utf8");
  const prd = (await call(client, "ingest_prd", { source: { path: inputFile } })).result;
  expect(prd.prdRef).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(prd.scenarios).toBeGreaterThan(0);
  expect(JSON.stringify(prd)).not.toContain("account_id");
  const source = await readAll(client, prd.prdRef, "sources");
  expect(source.count).toBeGreaterThan(1);
  expect(source.text).toContain("account_id");
  expect(source.text).toContain("requirements.md");
  expect(source.text).toContain("L1-");
  expect((await readAll(client, prd.prdRef, "scenarios")).text).toContain("新增按钮");
  expect((await readAll(client, prd.prdRef, "sources", { query: "account_id" })).matchedRecords).toBeGreaterThan(0);
  const noMatch = await readAll(client, prd.prdRef, "sources", { query: "not-in-requirements" });
  expect(noMatch.text).toBe("");

  const scenario = (await readAll(client, prd.prdRef, "scenarios")).text
    .split("\n\n").map(item => JSON.parse(item)).find(item => item.description.includes("新增按钮"));
  const businessAnalysis = { prdHash: prd.hash, requirements: [{
    id: "add-account", name: "新增账户", operation: "create", disposition: "api",
    reason: "账户页提交新增并展示结果", targets: [scenario.id], evidence: [scenario.evidence],
    frontend: { page: "账户页", trigger: "点击新增按钮", outcome: "展示新增结果", preconditions: [], failures: [] },
    dataNeeds: [{ id: "account", label: "账户标识", direction: "request",
      fieldPaths: [["account_id"]], evidence: scenario.evidence }],
    fields: [],
  }] };
  const front = (await call(client, "build_contract", { project: "账户", prdRef: prd.prdRef })).result;
  expect(front.endpoints).toBe(2);
  const inventory = await readAll(client, front.frontendRef, "inventory");
  const inventoryItems = inventory.text.split("\n\n").map(item => JSON.parse(item));
  expect(inventoryItems).toHaveLength(front.inventory);
  expect(inventoryItems.map(item => item.id)).toEqual(["EP-001", "EP-002"]);
  expect((await readAll(client, front.frontendRef, "inventory", { focus: "EP-001" })).matchedRecords).toBe(1);
  const endpoints = await readAll(client, front.frontendRef, "endpoints");
  expect(endpoints.text).toContain("account_id");
  expect(endpoints.text).toContain("success");
  expect((await readAll(client, front.frontendRef, "coverage")).text).toContain("scenario:");
  expect(front.quality).toMatchObject({ status: "draft", accuracyClaim: "not-measured" });
  expect((await readAll(client, front.frontendRef, "quality")).text).toContain("SEMANTIC_ANALYSIS_MISSING");
  const single = await readAll(client, front.frontendRef, "endpoints", { focus: "EP-001" });
  expect(single.matchedRecords).toBe(1);
  const rendered = (await call(client, "render_contract_md", { frontendRef: front.frontendRef })).result;
  const document = await readAll(client, rendered.document1Ref, "document1");
  expect(document.text.length).toBe(rendered.chars);
  expect(document.text).toContain("account_id");
  expect(document.text).toContain("success");

  const supplemented = (await call(client, "build_contract", {
    project: "账户", prdRef: prd.prdRef, businessAnalysis,
  })).result;
  const supplementedEndpoints = await readAll(client, supplemented.frontendRef, "endpoints");
  expect(supplementedEndpoints.text).toContain("账户页 · 点击新增按钮");
  expect(supplemented.endpoints).toBe(front.endpoints);
  expect(supplemented.fieldAudit).toMatchObject({ dataNeeds: 1, modeled: 1, missing: 0 });
  const fieldAudit = await readAll(client, supplemented.frontendRef, "field-audit", { focus: "add-account" });
  expect(fieldAudit.matchedRecords).toBe(1);
  expect(JSON.parse(fieldAudit.text).status).toBe("modeled");
  const supplementedPipeline = (await call(client, "run_pipeline", {
    project: "账户", feature: "语义新增", requirementsRef: prd.prdRef, businessAnalysis,
    outputDirectory: path.join(directory, "output"),
  })).result;
  expect((await readAll(client, supplementedPipeline.pipelineRef, "endpoints")).text).toBe(supplementedEndpoints.text);
  expect((await readAll(client, supplementedPipeline.pipelineRef, "inventory")).text)
    .toBe((await readAll(client, supplemented.frontendRef, "inventory")).text);
  expect((await readAll(client, supplementedPipeline.pipelineRef, "field-audit", { focus: "add-account" })).text)
    .toBe(fieldAudit.text);

  const result = (await call(client, "run_pipeline", {
    project: "账户", feature: "新增", requirementsRef: prd.prdRef, outputDirectory: path.join(directory, "output"),
  })).result;
  expect(result.frontendRef).toMatch(/^sha256:/);
  expect(JSON.stringify(result)).not.toContain('"request":{');
  const publishedInventory = (await readAll(client, result.pipelineRef, "inventory")).text
    .split("\n\n").map(item => JSON.parse(item));
  expect(publishedInventory).toEqual(JSON.parse(await readFile(result.outputs.apiInventoryFile, "utf8")));
  expect((await readFile(result.outputs.document1File, "utf8"))).toBe((await readAll(client, result.pipelineRef, "document1")).text);
  expect((await readAll(client, result.pipelineRef, "coverage")).matchedRecords).toBeGreaterThan(0);
  const repeat = (await call(client, "run_pipeline", {
    project: "账户", feature: "新增", requirementsRef: prd.prdRef, outputDirectory: path.join(directory, "output"),
  })).result;
  expect(repeat.publication.document1.status).toBe("unchanged");
  expect(repeat.cache.misses).toEqual([]);

  expect(result.outputs.document2File).toBeUndefined();
  expect(JSON.parse(await readFile(result.outputs.qualityFile, "utf8")).status).toBe("draft");
  const previousDocument = await readFile(result.outputs.document1File, "utf8");
  const strict = await call(client, "run_pipeline", {
    project: "账户", feature: "新增", requirementsRef: prd.prdRef, qualityMode: "strict",
    outputDirectory: path.join(directory, "output"),
  }, true);
  expect(strict.error.message).toContain("Quality gate blocked");
  expect(await readFile(result.outputs.document1File, "utf8")).toBe(previousDocument);
  const obsolete = await call(client, "run_pipeline", {
    project: "账户", requirementsRef: prd.prdRef, apiDocRef: prd.prdRef,
  }, true);
  expect(obsolete.error.errorCode).toBe("INVALID_INPUT");

  const demoPath = path.join(directory, "demo");
  await mkdir(demoPath);
  await writeFile(path.join(demoPath, "App.vue"), "<template><div>账户</div></template>");
  const demo = (await call(client, "ingest_demo", { path: demoPath })).result;
  expect(demo.demoRef).toMatch(/^sha256:/);
  const withDemo = (await call(client, "run_pipeline", {
    project: "账户", feature: "列表", requirementsRef: prd.prdRef, demoRef: demo.demoRef,
    outputDirectory: path.join(directory, "output"),
  })).result;
  expect((await readAll(client, withDemo.pipelineRef, "endpoints")).text).toContain("account_id");

  const wrong = await call(client, "build_contract", { project: "账户", prdRef: front.frontendRef }, true);
  expect(wrong.error.errorCode).toBe("INVALID_INPUT");
  const missing = await call(client, "read_analysis", { ref: `sha256:${"0".repeat(64)}`, view: "sources" }, true);
  expect(missing.error.errorCode).toBe("INPUT_NOT_FOUND");
  const unsupported = await call(client, "read_analysis", { ref: prd.prdRef, view: "differences" }, true);
  expect(unsupported.error.errorCode).toBe("INVALID_INPUT");
  return { prd, result, toolChars: JSON.stringify(tools).length };
}
describe("compact MCP references", () => {
  // Real stdio child processes race for CPU and filesystem under a full parallel run; one retry keeps the signal without flaking the suite.
  it("keeps full artifacts accessible through bounded pages over real stdio", { retry: 1 }, async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "compact-mcp-"));
    const client = new Client({ name: "compact-stdio-test", version: "0.1.0" });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [path.resolve("packages/mcp-server/dist/index.js"), "--offline"], stderr: "pipe",
      env: { MCP_ARTIFACT_DIRECTORY: path.join(directory, "artifacts") } });
    try {
      await client.connect(transport);
      await workflow(client, directory);
    } finally {
      await client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("shares persisted refs across independent stateless HTTP requests and detects tampering", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "compact-mcp-"));
    const artifacts = path.join(directory, "artifacts");
    const http = await startHttpServer({ port: 0, artifactDirectory: artifacts, logger: createLogger(() => {}) });
    const first = new Client({ name: "compact-http-1", version: "0.1.0" });
    const second = new Client({ name: "compact-http-2", version: "0.1.0" });
    try {
      await first.connect(new StreamableHTTPClientTransport(new URL(http.url)));
      const { prd } = await workflow(first, directory);
      await second.connect(new StreamableHTTPClientTransport(new URL(http.url)));
      expect((await readAll(second, prd.prdRef, "sources")).text).toContain("新增账户");
      await writeFile(path.join(artifacts, `${prd.prdRef.slice(7)}.json`), "{}");
      const tampered = await call(second, "read_analysis", { ref: prd.prdRef, view: "sources" }, true);
      expect(tampered.error.errorCode).toBe("INVALID_INPUT");
    } finally {
      await first.close();
      await second.close();
      await http.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
