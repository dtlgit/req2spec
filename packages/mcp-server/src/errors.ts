import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AnalysisError } from "@req2spec/analysis-core";

export const ERROR_CODES = [
  "INVALID_INPUT", "TOOL_NOT_FOUND", "UNSUPPORTED_CONTRACT_VERSION", "INTERNAL_ERROR",
  "INPUT_NOT_FOUND", "INPUT_TOO_LARGE", "UNSUPPORTED_INPUT", "NETWORK_ERROR",
] as const;
export type ErrorCode = typeof ERROR_CODES[number];
export const errorBodySchema = z.strictObject({ errorCode: z.enum(ERROR_CODES), message: z.string() });

export class ToolError extends Error {
  constructor(public readonly errorCode: ErrorCode, message: string) {
    super(message);
    this.name = "ToolError";
  }
}

// A bare "does not match the schema" leaves the caller guessing which nested field is wrong,
// so every issue is reported with its exact path.
function describePath(path: readonly PropertyKey[]) {
  return path.reduce<string>((text, key) => typeof key === "number" ? `${text}[${key}]` : text ? `${text}.${String(key)}` : String(key), "")
    || "(root)";
}

export function schemaMismatchMessage(error: z.ZodError) {
  const shown = error.issues.slice(0, 10).map(issue => `${describePath(issue.path)}: ${issue.message}`);
  const message = `Input does not match the tool schema: ${shown.join("; ")}${error.issues.length > shown.length ? ` (+${error.issues.length - shown.length} more)` : ""}`;
  return message.length > 1500 ? `${message.slice(0, 1497)}...` : message;
}

export function errorResult(error: unknown, traceId: string): CallToolResult {
  const known = error instanceof ToolError || error instanceof AnalysisError;
  const body = {
    traceId,
    error: {
      errorCode: known ? error.errorCode : error instanceof z.ZodError ? "INVALID_INPUT" : "INTERNAL_ERROR",
      message: known ? error.message : error instanceof z.ZodError ? schemaMismatchMessage(error) : "Internal tool error",
    },
  };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
}
