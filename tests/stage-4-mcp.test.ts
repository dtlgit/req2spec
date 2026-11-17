import path from "node:path";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { startHttpServer } from "../packages/mcp-server/src/http.js";
import { createLogger } from "../packages/mcp-server/src/logger.js";

async function calls(client: Client) {
  const tools = (await client.listTools()).tools;
  for (const name of ["diff_contracts", "render_diff_md", "confirm_mapping"]) {
    expect(tools.some(tool => tool.name === name)).toBe(false);
    const removed = await client.callTool({ name, arguments: { reason: "private-confirmation" } });
    expect(removed.isError).toBe(true);
    expect(removed.structuredContent).toMatchObject({ error: { errorCode: "TOOL_NOT_FOUND" } });
  }
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  for (const name of ["build_contract", "render_contract_md", "run_pipeline"]) {
    const tool = tools.find(tool => tool.name === name)!;
    expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect((tool.inputSchema.properties as Record<string, unknown>).apiDoc).toBeUndefined();
    const validate = ajv.compile(tool.outputSchema!);
    const invalid = await client.callTool({ name, arguments: {} });
    expect(invalid.isError).toBe(true);
    expect(validate(invalid.structuredContent), JSON.stringify(validate.errors)).toBe(true);
  }
}

describe("removed comparison workflows over full MCP", () => {
  it("does not expose comparison or mapping in stdio", async () => {
    const client = new Client({ name: "removed-diff-stdio", version: "0.1.0" });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [path.resolve("packages/mcp-server/dist/index.js"), "--offline"], stderr: "pipe",
      env: { MCP_CONTEXT_MODE: "full" } });
    let logs = "";
    transport.stderr?.on("data", chunk => { logs += chunk.toString(); });
    try { await client.connect(transport); await calls(client); }
    finally { await client.close(); }
    expect(logs).not.toContain("private-confirmation");
  });
  it("does not expose comparison or mapping in HTTP", async () => {
    const http = await startHttpServer({ port: 0, contextMode: "full", logger: createLogger(() => {}) });
    const client = new Client({ name: "removed-diff-http", version: "0.1.0" });
    try { await client.connect(new StreamableHTTPClientTransport(new URL(http.url))); await calls(client); }
    finally { await client.close(); await http.close(); }
  });
});
