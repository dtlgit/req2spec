#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { startHttpServer } from "./http.js";
import { createLogger, newTraceId } from "./logger.js";
import { createServer } from "./server.js";
import { offlineMode } from "@req2spec/analysis-core";

export function parseArguments(args: string[]) {
  const values: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key || !["--transport", "--host", "--port"].includes(key) || value === undefined || value.startsWith("--")) {
      throw new Error("Usage: --transport stdio|http [--host 127.0.0.1] [--port 3000]");
    }
    if (values[key] !== undefined) throw new Error(`Duplicate argument: ${key}`);
    values[key] = value;
  }
  const transport = values["--transport"] ?? "stdio";
  if (!["stdio", "http"].includes(transport)) throw new Error("Transport must be stdio or http");
  if (transport === "stdio" && (values["--host"] || values["--port"])) throw new Error("Host/port require HTTP transport");
  const rawPort = values["--port"] ?? process.env.MCP_PORT ?? "3000";
  if (!/^\d+$/.test(rawPort)) throw new Error("Port must be an integer");
  const port = Number(rawPort);
  if (port < 1 || port > 65535) throw new Error("Port must be between 1 and 65535");
  return { transport, host: values["--host"] ?? "127.0.0.1", port };
}

async function main() {
  const logger = createLogger();
  const args = process.argv.slice(2);
  if (args.includes("--offline")) {
    if (args.filter(arg => arg === "--offline").length !== 1) throw new Error("Duplicate offline option");
    process.env.MCP_OFFLINE = "1";
    args.splice(args.indexOf("--offline"), 1);
  }
  const offline = offlineMode();
  const options = parseArguments(args);
  if (offline && options.transport === "http" && !["127.0.0.1", "::1", "localhost"].includes(options.host)) {
    throw new Error("Offline HTTP transport must bind to loopback");
  }
  let close: () => Promise<void>;
  if (options.transport === "http") {
    const token = process.env.MCP_HTTP_TOKEN;
    if (token !== undefined && token.trim().length === 0) throw new Error("MCP_HTTP_TOKEN cannot be empty");
    const http = await startHttpServer({ ...options, ...(token === undefined ? {} : { token }), logger });
    close = () => http.close();
  } else {
    const server = createServer(logger);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    logger.info("server.started", newTraceId(), { transport: "stdio" });
    close = () => server.close();
    server.server.onclose = () => { void shutdown(); };
  }
  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    const timeout = setTimeout(() => process.exit(1), 5_000).unref();
    try {
      await close();
      logger.info("server.stopped", newTraceId());
    } catch {
      process.exitCode = 1;
      logger.error("server.shutdown_failed", newTraceId());
    } finally {
      clearTimeout(timeout);
    }
  }
  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
}

main().catch(() => {
  createLogger().error("server.start_failed", newTraceId(), { errorCode: "CONFIGURATION_ERROR" });
  process.exitCode = 1;
});
