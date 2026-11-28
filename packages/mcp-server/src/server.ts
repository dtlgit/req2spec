import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { errorResult, ToolError } from "./errors.js";
import { createLogger, newTraceId, type Logger } from "./logger.js";
import { toolRegistry } from "./tools/registry.js";
import { compactToolRegistry } from "./tools/compact.js";
import { ArtifactStore } from "./tools/artifacts.js";

export interface ServerOptions { contextMode?: "compact" | "full"; artifactDirectory?: string }
const compactInstructions = [
  "Analyze frontend needs from unified requirements, not from Demo implementation limits. Deliver ONE frontend interface requirements document with a complete API inventory and nested request/response contracts for backend alignment. Backend ingestion, comparison and mapping are not supported.",
  "Default tools use persistent local refs and bounded read_analysis pages. Ingest once; read requirements sources without filtering through nextOffset=null, then inspect scenarios/needs and relevant Demo sources. Literal search only locates evidence; it does not establish understanding or full coverage.",
  "Requirement images are registered, never recognized: submit the image and its transcript in one ingest_prd call, quote only the transcript, keep image coverage at candidate, and treat transcript fidelity as human review.",
  "Supply businessAnalysis with current hashes and exact file/line quotes. Bind PRD section/scenario IDs or API/interaction keys; describe page, trigger, expected outcome and supported preconditions/failures. Classify API, frontend-only or pending. PRD-only requirements remain; never invent code events, published routes or fields. No implicit language-model call.",
  "Preserve English wire keys and full nested models, arrays, variants, examples, constraints and errors. Proposed names use fields[].design={sourceLabel,reason}; sourceLabel must occur in evidence. Quotes validate location, not semantic truth. Read quality, inventory, field-audit, endpoints and coverage pages; extracted-item coverage is not a zero-omission guarantee.",
  "Quality checks require evidence-bound semantic analysis, explicit section/scenario review, frontend page/trigger/outcome and accounted-for data needs. Resolve blockers before publishing with qualityMode=strict. Default qualityMode=draft saves explicit unresolved issues. checks-passed means verifiable checks passed, never measured business accuracy or human approval.",
  "run_pipeline first creates root/<project>-<feature>/, then publishes the complete SINGLE document directly there and analysis files under 分析文件/: reusable contract, inventory, coverage, field/quality audits and latest.json at its root, review/runtime metadata under state/, immutable snapshots under runs/. It removes manifest-tracked generated files this run no longer publishes and never touches user files or history. Return paths/status/counts/refs in compact mode. Read document1 pages as needed; never shorten final contracts. Update existing outputs in place using publication.updateTarget and existingFeatureDirectory; outputDirectory is the parent root. Inspect original files before regeneration, which replaces manual edits. Never edit runs/ history.",
  "Keep 文档说明, 接口需求总览, 前端交互与接口映射, operation-grouped complete API details and conditional 需求缺口 in that order. Keep metadata in analysis files; preserve all parameters, separate request/response JSON examples, constraints, usage and unresolved facts. No invented wrappers or confirmed methods/routes.",
  "Offline by default. Human review requires explicit confirmation and never hides blockers. Artifacts may contain confidential source and persist in MCP_ARTIFACT_DIRECTORY. Full-object compatibility is opt-in via MCP_CONTEXT_MODE=full; it returns objects instead of refs, with the same single-document scope and quality rules.",
].join(" ");

export type ToolExecutor = (input: unknown) => Promise<Record<string, unknown>>;

export async function executeTool(
  name: string, input: unknown, executor: ToolExecutor, logger: Logger, compact = false,
): Promise<CallToolResult> {
  const traceId = newTraceId();
  const started = performance.now();
  logger.info("tool.started", traceId, { tool: name });
  try {
    const output = { ...await executor(input), traceId };
    logger.info("tool.completed", traceId, { tool: name, durationMs: Math.round(performance.now() - started) });
    return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
  } catch (error) {
    const result = errorResult(error, traceId);
    const body = result.structuredContent as { error: { errorCode: string } };
    logger.error("tool.failed", traceId, {
      tool: name, errorCode: body.error.errorCode, durationMs: Math.round(performance.now() - started),
    });
    return result;
  }
}

export function createServer(logger: Logger = createLogger(), options: ServerOptions = {}) {
  const compact = (options.contextMode ?? process.env.MCP_CONTEXT_MODE ?? "compact") !== "full";
  const registry = compact ? compactToolRegistry(new ArtifactStore(options.artifactDirectory)) : toolRegistry;
  const server = new McpServer(
    { name: "req2spec", version: "0.1.0" },
    { capabilities: { tools: {} }, instructions: compactInstructions },
  );
  for (const tool of registry) server.registerTool(tool.name, {
    description: tool.description, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema,
    annotations: { readOnlyHint: !["run_pipeline", "submit_review"].includes(tool.name),
      destructiveHint: false, idempotentHint: tool.name !== "build_contract", openWorldHint: tool.openWorld },
  }, (input: unknown) => executeTool(tool.name, input, tool.execute, logger, compact));
  // Use the SDK's public dispatcher API so pre-handler validation failures also
  // follow our error envelope instead of the high-level SDK's text-only error.
  server.server.setRequestHandler(CallToolRequestSchema, request =>
    executeTool(request.params.name, request.params.arguments, async input => {
      const tool = registry.find(tool => tool.name === request.params.name);
      if (!tool) throw new ToolError("TOOL_NOT_FOUND", "Unknown tool");
      if (request.params.task !== undefined) throw new ToolError("INVALID_INPUT", "Task execution is not supported");
      return tool.execute(input);
    }, logger, compact),
  );
  return server;
}
