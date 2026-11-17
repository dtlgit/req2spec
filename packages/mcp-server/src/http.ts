import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpListener, type Server } from "node:http";
import { localhostHostValidation } from "@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ErrorRequestHandler } from "express";
import express from "express";
import type { Logger } from "./logger.js";
import { createLogger, newTraceId } from "./logger.js";
import { createServer, type ServerOptions } from "./server.js";

export interface HttpOptions extends ServerOptions {
  host?: string;
  port?: number;
  token?: string;
  logger?: Logger;
}

export async function startHttpServer(options: HttpOptions = {}) {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 3000;
  const logger = options.logger ?? createLogger();
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) {
    throw new Error("HTTP is restricted to loopback");
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid HTTP port");
  if (options.token !== undefined && options.token.trim().length === 0) throw new Error("HTTP token cannot be empty");
  const app = express();
  app.use(localhostHostValidation());
  app.use(express.json({ limit: "32mb" }));
  const active = new Set<{ server: McpServer; transport: StreamableHTTPServerTransport }>();
  let closing = false;

  app.all("/mcp", async (req, res) => {
    const traceId = newTraceId();
    const httpError = (status: number, errorCode: string, message: string) => {
      res.status(status).json({ isError: true, traceId, error: { errorCode, message } });
    };
    res.setHeader("X-Trace-Id", traceId);
    // No browser origins are needed for local MCP clients; block cross-site requests.
    if (req.headers.origin !== undefined) return httpError(403, "FORBIDDEN_ORIGIN", "Browser origins are not allowed");
    if (options.token !== undefined) {
      const actual = Buffer.from(req.headers.authorization ?? "");
      const expected = Buffer.from(`Bearer ${options.token}`);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        return httpError(401, "UNAUTHORIZED", "A valid bearer token is required");
      }
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return httpError(405, "METHOD_NOT_ALLOWED", "Stateless MCP accepts POST only");
    }
    if (closing) return httpError(503, "SERVER_SHUTTING_DOWN", "Server is shutting down");
    const server = createServer(logger, options);
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    const connection = { server, transport };
    active.add(connection);
    const cleanup = () => {
      active.delete(connection);
      void server.close().catch(() => logger.error("http.close_failed", traceId));
    };
    res.on("close", cleanup);
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      logger.error("http.request_failed", traceId);
      if (!res.headersSent) httpError(500, "INTERNAL_ERROR", "Internal transport error");
      else res.end();
      cleanup();
    }
  });
  const handleBodyError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const traceId = newTraceId();
    const tooLarge = typeof error === "object" && error !== null && "type" in error
      && error.type === "entity.too.large";
    const errorCode = tooLarge ? "PAYLOAD_TOO_LARGE" : "INVALID_HTTP_REQUEST";
    logger.error("http.invalid_request", traceId, { errorCode });
    res.setHeader("X-Trace-Id", traceId);
    res.status(tooLarge ? 413 : 400).json({
      isError: true, traceId, error: {
        errorCode, message: tooLarge ? "HTTP request body is too large" : "Invalid HTTP request body",
      },
    });
  };
  app.use(handleBodyError);

  const listener = await new Promise<Server>((resolve, reject) => {
    const listening = createHttpListener(app);
    listening.once("error", reject);
    listening.listen(port, host, () => resolve(listening));
  });
  const address = listener.address();
  if (address === null || typeof address === "string") throw new Error("HTTP address unavailable");
  const url = `http://${host === "::1" ? "[::1]" : host}:${address.port}/mcp`;
  logger.info("server.started", newTraceId(), { transport: "http", url });

  return {
    url,
    async close() {
      closing = true;
      await Promise.all([...active].map(connection => connection.server.close()));
      active.clear();
      await new Promise<void>((resolve, reject) => {
        listener.close(error => error ? reject(error) : resolve());
        listener.closeAllConnections();
      });
    },
  };
}
