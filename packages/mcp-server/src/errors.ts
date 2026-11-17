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

export function errorResult(error: unknown, traceId: string): CallToolResult {
  const known = error instanceof ToolError || error instanceof AnalysisError;
  const body = {
    traceId,
    error: {
      errorCode: known ? error.errorCode : error instanceof z.ZodError ? "INVALID_INPUT" : "INTERNAL_ERROR",
      message: known ? error.message : error instanceof z.ZodError ? "Input does not match the tool schema" : "Internal tool error",
    },
  };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
}
