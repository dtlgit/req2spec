import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { startHttpServer } from "../packages/mcp-server/src/http.js";
import { createLogger } from "../packages/mcp-server/src/logger.js";

async function calls(client: Client) {
  const tools = (await client.listTools()).tools;
  expect(tools).toHaveLength(8);
  expect(tools.some(tool => tool.name === "ingest_api_doc")).toBe(false);
  const removed = await client.callTool({ name: "ingest_api_doc",
    arguments: { project: "private-backend", source: { path: "secret-document.yaml" } } });
  expect(removed.isError).toBe(true);
  expect(removed.structuredContent).toMatchObject({ error: { errorCode: "TOOL_NOT_FOUND" } });
  const obsolete = await client.callTool({ name: "run_pipeline",
    arguments: { project: "x", requirements: { text: "查询账户" }, apiDoc: { source: { text: "secret-backend" } } } });
  expect(obsolete.isError).toBe(true);
  expect(obsolete.structuredContent).toMatchObject({ error: { errorCode: "INVALID_INPUT" } });
  expect(JSON.stringify(obsolete)).not.toContain("secret-backend");
}

describe("removed backend ingestion over full MCP", () => {
  it("rejects obsolete stdio calls without leaking private arguments", async () => {
    const client = new Client({ name: "single-document-stdio", version: "0.1.0" });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [path.resolve("packages/mcp-server/dist/index.js"), "--offline"], stderr: "pipe",
      env: { MCP_CONTEXT_MODE: "full" } });
    let logs = "";
    transport.stderr?.on("data", chunk => { logs += chunk.toString(); });
    try { await client.connect(transport); await calls(client); }
    finally { await client.close(); }
    for (const value of ["secret-document", "secret-backend", "private-backend"]) expect(logs).not.toContain(value);
    expect(logs).toContain("tool.failed");
  });
  it("rejects obsolete calls over stateless HTTP", async () => {
    const http = await startHttpServer({ port: 0, contextMode: "full", logger: createLogger(() => {}) });
    const client = new Client({ name: "single-document-http", version: "0.1.0" });
    try { await client.connect(new StreamableHTTPClientTransport(new URL(http.url))); await calls(client); }
    finally { await client.close(); await http.close(); }
  });
});
