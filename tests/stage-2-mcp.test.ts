import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { startHttpServer } from "../packages/mcp-server/src/http.js";
import { createLogger } from "../packages/mcp-server/src/logger.js";
import { contractSchema } from "../packages/contract-schema/src/index.js";

const root = path.resolve("fixtures/stage-2/typed-vue");
const uuid = /^[a-f0-9-]{36}$/;
async function fullChain(client: Client) {
  const outputs: { traceId: string }[] = [];
  async function call(name: string, args: Record<string, unknown>, key: string) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ traceId: expect.stringMatching(uuid) });
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
    const body = result.structuredContent as Record<string, unknown> & { traceId: string };
    outputs.push(body);
    return body[key];
  }
  const prd = await call("ingest_prd", { source: { path: path.join(root, "prd.md") } }, "prd");
  const demo = await call("ingest_demo", { path: root }, "demo");
  const contract = await call("build_contract", {
    project: "mcp-chain", prd, demo, generatedAt: "2026-11-03T12:00:00Z",
  }, "contract");
  expect(contractSchema.safeParse(contract).success).toBe(true);
  expect(outputs[2]).toMatchObject({ apiInventory: expect.any(Array), coverage: { items: expect.any(Array),
    summary: { conclusion: "needs-review" } } });
  const markdown = await call("render_contract_md", { contract }, "markdown");
  expect(markdown).toContain("# mcp-chain功能前端接口需求说明书 v0.1");
  expect(markdown).toContain("selected_id");
  expect(new Set(outputs.map(output => output.traceId)).size).toBe(4);
  for (const name of ["ingest_prd", "ingest_demo", "build_contract", "render_contract_md"]) {
    const invalid = await client.callTool({ name, arguments: {} });
    expect(invalid.isError).toBe(true);
    expect(invalid.structuredContent).toMatchObject({ error: { errorCode: "INVALID_INPUT" }, traceId: expect.stringMatching(uuid) });
  }
  const missing = await client.callTool({ name: "ingest_demo", arguments: { path: "missing-stage-2-demo" } });
  expect(missing.structuredContent).toMatchObject({ error: { errorCode: "INPUT_NOT_FOUND" } });
  const unsafe = await client.callTool({ name: "ingest_prd", arguments: { source: { url: "http://127.0.0.1/prd" } } });
  expect(unsafe.structuredContent).toMatchObject({ error: { errorCode: "UNSUPPORTED_INPUT" } });
}
describe("stage 2 real MCP transports", () => {
  it("runs all four tools over stdio and keeps business contents out of logs", async () => {
    const client = new Client({ name: "stage-2-stdio", version: "0.1.0" });
    const transport = new StdioClientTransport({
      command: process.execPath, args: [path.resolve("packages/mcp-server/dist/index.js")], stderr: "pipe",
      env: { MCP_CONTEXT_MODE: "full" },
    });
    let logs = "";
    transport.stderr?.on("data", chunk => { logs += chunk.toString(); });
    try {
      await client.connect(transport);
      await fullChain(client);
    } finally { await client.close(); }
    expect(logs).not.toContain("Selected reward identifier");
    expect(logs).not.toContain(root);
    expect(logs.trim().split(/\r?\n/).map(line => JSON.parse(line)).some(log => log.tool === "build_contract" && log.event === "tool.completed")).toBe(true);
  });
  it("runs the same chain over stateless HTTP with no dependence on server sessions", async () => {
    const http = await startHttpServer({ port: 0, contextMode: "full", logger: createLogger(() => {}) });
    const client = new Client({ name: "stage-2-http", version: "0.1.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(http.url)));
      await fullChain(client);
      const larger = await client.callTool({ name: "ingest_prd", arguments: { source: { text: "PRD\n".repeat(30_000) } } });
      expect(larger.isError).not.toBe(true);
      expect(larger.structuredContent).toHaveProperty("prd");
    } finally {
      await client.close();
      await http.close();
    }
  });
});
