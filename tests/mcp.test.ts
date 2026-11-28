import { spawnSync } from "node:child_process";
import { request } from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../packages/mcp-server/src/logger.js";
import { createServer, executeTool } from "../packages/mcp-server/src/server.js";
import { startHttpServer } from "../packages/mcp-server/src/http.js";
import { errorResult } from "../packages/mcp-server/src/errors.js";
import { pipelineInputSchema } from "../packages/workflow-core/src/pipeline.js";

const createClient = () => new Client({ name: "stage-1-test-client", version: "0.1.0" });
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

async function checkEcho(client: Client) {
  const tools = await client.listTools();
  expect(tools.tools.map(tool => tool.name)).toEqual(["echo", "ingest_prd", "ingest_demo", "build_contract",
    "render_contract_md", "run_pipeline", "get_review_queue", "submit_review", "read_analysis"]);
  expect(tools.tools[0]?.inputSchema).toMatchObject({
    type: "object", required: ["message"], additionalProperties: false,
  });
  const result = await client.callTool({ name: "echo", arguments: { message: "hello MCP" } });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({ message: "hello MCP", traceId: expect.stringMatching(uuid) });
  expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
}

describe("MCP skeleton", () => {
  it("connects and calls echo over real stdio without log pollution", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve("packages/mcp-server/dist/index.js")],
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", chunk => { stderr += chunk.toString(); });
    const client = createClient();
    try {
      await client.connect(transport);
      await checkEcho(client);
      const result = await client.callTool({ name: "echo", arguments: { message: 123 } });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        traceId: expect.stringMatching(uuid), error: { errorCode: "INVALID_INPUT" },
      });
    } finally {
      await client.close();
    }
    const logs = stderr.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(logs.some(log => log.event === "server.started" && log.transport === "stdio")).toBe(true);
    expect(logs.some(log => log.event === "tool.completed")).toBe(true);
    expect(stderr).not.toContain("hello MCP");
  });

  it("returns uniform errors for invalid and unknown tool calls", async () => {
    const lines: string[] = [];
    const server = createServer(createLogger(line => lines.push(line)));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = createClient();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      for (const args of [{}, { message: 1 }, { message: "x", extra: true }, { message: "x".repeat(16_385) }]) {
        const result = await client.callTool({ name: "echo", arguments: args });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          traceId: expect.stringMatching(uuid), error: { errorCode: "INVALID_INPUT" },
        });
        const body = result.structuredContent as { traceId: string };
        expect(lines.map(line => JSON.parse(line)).filter(log => log.traceId === body.traceId).map(log => log.event))
          .toEqual(["tool.started", "tool.failed"]);
      }
      const unknown = await client.callTool({ name: "unsupported_tool", arguments: {} });
      expect(unknown.isError).toBe(true);
      expect(unknown.structuredContent).toMatchObject({ error: { errorCode: "TOOL_NOT_FOUND" } });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("reports the offending input path instead of a generic schema message", () => {
    const hash = `sha256:${"a".repeat(64)}`;
    const extra = pipelineInputSchema.safeParse({
      project: "probe", requirements: { text: "用户在列表页查询广告数据。" },
      businessAnalysis: { prdHash: hash, requirements: [], fields: [] },
    });
    expect(extra.success).toBe(false);
    const extraBody = errorResult(extra.error, "trace").structuredContent as { error: { errorCode: string; message: string } };
    expect(extraBody.error.errorCode).toBe("INVALID_INPUT");
    expect(extraBody.error.message).toContain("businessAnalysis");
    expect(extraBody.error.message).toContain("fields");

    const missing = pipelineInputSchema.safeParse({
      project: "probe", requirements: { text: "用户在列表页查询广告数据。" },
      businessAnalysis: { prdHash: hash, requirements: [{
        id: "list", name: "查询列表", disposition: "api", reason: "列表页查询",
        evidence: [{ type: "prd", quote: "查询广告数据", loc: "L1" }],
        fields: [{ scope: "list", path: ["list"], type: "string" }],
      }] },
    });
    expect(missing.success).toBe(false);
    const missingBody = errorResult(missing.error, "trace").structuredContent as { error: { message: string } };
    expect(missingBody.error.message).toContain("requirements[0].fields[0]");
  });

  it("sanitizes unexpected errors and does not log sensitive arguments", async () => {
    const lines: string[] = [];
    const result = await executeTool("test", { password: "private-input" }, async () => {
      throw new Error("SECRET /private/document/path");
    }, createLogger(line => lines.push(line)));
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { errorCode: "INTERNAL_ERROR", message: "Internal tool error" } });
    const all = `${JSON.stringify(result)}\n${lines.join("\n")}`;
    expect(all).not.toContain("SECRET");
    expect(all).not.toContain("private-input");
    expect(all).not.toContain("/private/document/path");
  });

  it("connects multiple independent clients over stateless Streamable HTTP", async () => {
    const http = await startHttpServer({ port: 0, logger: createLogger(() => {}) });
    const clients = [createClient(), createClient()];
    try {
      await Promise.all(clients.map(async client => {
        await client.connect(new StreamableHTTPClientTransport(new URL(http.url)));
        await checkEcho(client);
        const result = await client.callTool({ name: "echo", arguments: { message: false } });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({ error: { errorCode: "INVALID_INPUT" } });
      }));
    } finally {
      await Promise.all(clients.map(client => client.close()));
      await http.close();
    }
  });

  it("supports an optional HTTP bearer token", async () => {
    const http = await startHttpServer({ port: 0, token: "test-only-token", logger: createLogger(() => {}) });
    const client = createClient();
    try {
      const response = await fetch(http.url, { method: "POST" });
      expect(response.status).toBe(401);
      const body = await response.json();
      expect(body).toMatchObject({ isError: true, error: { errorCode: "UNAUTHORIZED" } });
      expect(body.traceId).toBe(response.headers.get("x-trace-id"));
      await client.connect(new StreamableHTTPClientTransport(new URL(http.url), {
        requestInit: { headers: { Authorization: "Bearer test-only-token" } },
      }));
      await checkEcho(client);
    } finally {
      await client.close();
      await http.close();
    }
  });

  it("rejects cross-origin browser calls, DNS rebinding and non-POST requests", async () => {
    const http = await startHttpServer({ port: 0, logger: createLogger(() => {}) });
    try {
      const crossOrigin = await fetch(http.url, { method: "POST", headers: { Origin: "https://untrusted.example" } });
      expect(crossOrigin.status).toBe(403);
      expect(await crossOrigin.json()).toMatchObject({ error: { errorCode: "FORBIDDEN_ORIGIN" } });
      const reboundStatus = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(http.url, { method: "POST", headers: { Host: "untrusted.example" } }, res => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end();
      });
      expect(reboundStatus).toBe(403);
      const get = await fetch(http.url);
      expect(get.status).toBe(405);
      expect(get.headers.get("allow")).toBe("POST");
    } finally {
      await http.close();
    }
  });

  it("rejects public binding and invalid ports", async () => {
    await expect(startHttpServer({ host: "0.0.0.0", port: 0 })).rejects.toThrow("loopback");
    await expect(startHttpServer({ port: -1 })).rejects.toThrow("port");
    await expect(startHttpServer({ port: 65536 })).rejects.toThrow("port");
    await expect(startHttpServer({ port: 0, token: " " })).rejects.toThrow("token");
  });

  it("sanitizes malformed JSON and oversized HTTP bodies", async () => {
    const logs: string[] = [];
    const http = await startHttpServer({ port: 0, logger: createLogger(line => logs.push(line)) });
    try {
      for (const [payload, status, errorCode] of [
        ['{"secret-token": private-value}', 400, "INVALID_HTTP_REQUEST"],
        [JSON.stringify({ secret: "secret-token".repeat(3_100_000) }), 413, "PAYLOAD_TOO_LARGE"],
      ] as const) {
        const response = await fetch(http.url, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: payload,
        });
        expect(response.status).toBe(status);
        const body = await response.text();
        expect(body).not.toContain("secret-token");
        expect(body).not.toContain("private-value");
        expect(JSON.parse(body)).toMatchObject({
          isError: true, traceId: response.headers.get("x-trace-id"), error: { errorCode },
        });
      }
      expect(logs.join("\n")).not.toContain("secret-token");
      expect(logs.join("\n")).not.toContain("private-value");
    } finally {
      await http.close();
    }
  });

  it("fails clearly on an occupied port rather than silently switching", async () => {
    const http = await startHttpServer({ port: 0, logger: createLogger(() => {}) });
    try {
      const port = Number(new URL(http.url).port);
      await expect(startHttpServer({ port, logger: createLogger(() => {}) })).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
      await http.close();
    }
  });

  it.each([
    ["--transport", "unknown"],
    ["--transport", "http", "--port", "NaN"],
    ["--transport", "http", "--port", "0"],
    ["--transport", "http", "--port", "65536"],
    ["--transport", "http", "--host", "0.0.0.0"],
    ["--transport", "stdio", "--port", "3000"],
    ["--transport"],
    ["--transport", "stdio", "--transport", "http"],
  ])("rejects invalid CLI configuration %j", (...args) => {
    const result = spawnSync(process.execPath, ["packages/mcp-server/dist/index.js", ...args], {
      encoding: "utf8", timeout: 5_000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr.trim())).toMatchObject({
      level: "error", event: "server.start_failed", errorCode: "CONFIGURATION_ERROR", traceId: expect.stringMatching(uuid),
    });
  });
});
