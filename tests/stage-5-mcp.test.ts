import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { startHttpServer } from "../packages/mcp-server/src/http.js";
import { createLogger } from "../packages/mcp-server/src/logger.js";
import { projectFeatureFolder } from "../packages/workflow-core/src/layout.js";

async function verify(client: Client) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "stage5-mcp-"));
  try {
    const tools = (await client.listTools()).tools;
    expect(tools.find(tool => tool.name === "ingest_prd")?.description).toContain("DOCX/XLSX");
    expect(tools).toHaveLength(8);
    expect(tools.find(tool => tool.name === "run_pipeline")?.description).toContain("optional Demo");
    const ajv = new Ajv({ strict: false }); addFormats(ajv);
    const validatePipelineInput = ajv.compile(tools.find(tool => tool.name === "run_pipeline")!.inputSchema);
    expect(validatePipelineInput({ project: "x", requirements: { text: "查询订单" } })).toBe(true);
    expect(validatePipelineInput({ project: "x", prd: { text: "旧需求" } })).toBe(true);
    expect(validatePipelineInput({ project: "x" })).toBe(false);
    expect(validatePipelineInput({ project: "x", prd: { text: "旧需求" }, requirements: { text: "新需求" } })).toBe(false);
    expect(validatePipelineInput({ project: "x", requirements: { text: "需求" }, apiDoc: {} })).toBe(false);
    expect(validatePipelineInput({ project: "x", requirements: { text: "需求" }, qualityMode: "strict" })).toBe(true);
    const validators = new Map(["run_pipeline", "get_review_queue", "submit_review"].map(name => {
      const tool = tools.find(tool => tool.name === name)!;
      expect(tool).toBeDefined();
      expect(tool.annotations?.readOnlyHint).toBe(name === "get_review_queue");
      return [name, ajv.compile(tool.outputSchema!)] as const;
    }));
    async function call(name: string, args: Record<string, unknown>, error = false) {
      const result = await client.callTool({ name, arguments: args });
      const value = result.structuredContent as Record<string, any>;
      expect(result.isError === true).toBe(error);
      expect(validators.get(name)!(value)).toBe(true);
      expect(value.traceId).toMatch(/^[a-f0-9-]{36}$/);
      return value;
    }
    const args = { project: "mcp-stage5", feature: "每日签到", prd: { path: path.resolve("fixtures/reference/case-01-sign/prd.md") },
      demo: { path: path.resolve("fixtures/reference/case-01-sign/demo") }, outputDirectory: directory };
    const first = (await call("run_pipeline", args)).pipeline;
    const requirementsOnly = (await call("run_pipeline", {
      project: "mcp-requirements-only", feature: "订单",
      requirements: { text: "## 查询订单列表\n展示订单列表。" }, outputDirectory: directory,
    })).pipeline;
    expect(requirementsOnly.frontend.meta.demoHash).toBeUndefined();
    expect(requirementsOnly.document1).toContain("依据：需求材料（未取得实现证据）");
    expect(first.offline).toBe(true);
    expect(first.project).toBe(args.project);
    expect(first.feature).toBe(args.feature);
    expect(first.outputs.projectDirectory).toBe(first.outputs.featureDirectory);
    expect(first.outputs.featureDirectory).toBe(path.join(directory, projectFeatureFolder(args.project, args.feature)));
    expect(first.outputs.outputDirectory).toBe(first.outputs.featureDirectory);
    expect(first.outputs.outputRootDirectory).toBe(directory);
    expect(first.publication.document1).toEqual({ file: first.outputs.document1File, status: "created" });
    expect(first.publication.updateTarget).toMatchObject({ project: args.project, feature: args.feature,
      outputDirectory: directory, existingFeatureDirectory: first.outputs.featureDirectory });
    expect((await readdir(first.outputs.outputDirectory)).sort()).toEqual(["分析文件", "每日签到前端接口需求说明书.md"].sort());
    expect(first.outputs.finalDirectory).toBe(first.outputs.featureDirectory);
    expect(path.dirname(first.outputs.document1File)).toBe(first.outputs.featureDirectory);
    expect(first.document1.split("\n")[0]).toBe("# 每日签到前端接口需求说明书 v0.1");
    expect(await readFile(first.outputs.document1File, "utf8")).toBe(first.document1);
    expect(first.reviewContext.stateDirectory).toBe(first.outputs.stateDirectory);
    const second = (await call("run_pipeline", args)).pipeline;
    expect(second.cache.misses).toEqual([]);
    expect(second.outputs.runDirectory).toBe(first.outputs.runDirectory);
    expect(second.publication.document1.status).toBe("unchanged");
    const instructions = client.getInstructions()!;
    expect(instructions).toContain("root/<project>-<feature>/");
    expect(tools.find(tool => tool.name === "run_pipeline")!.description).toContain("root/<project>-<feature>/");
    expect(instructions).toContain("existingFeatureDirectory");
    expect(instructions).toContain("in place");
    expect(instructions).toContain("strict");
    expect(instructions).toContain("quality");
    expect(first.quality.summary.accuracyClaim).toBe("not-measured");
    expect(first).not.toHaveProperty("document2");
    expect(instructions).toContain("文档说明");
    expect(instructions).toContain("前端交互与接口映射");
    expect(tools.find(tool => tool.name === "render_contract_md")!.description).toContain("does NOT save");
    const third = (await call("run_pipeline", { ...args, ...first.publication.updateTarget,
      outputDirectory: first.outputs.featureDirectory, prd: { text: "# Changed PRD\n## Additional flow" } })).pipeline;
    expect(third.outputs.document1File).toBe(first.outputs.document1File);
    expect(third.publication.document1.status).toBe("updated");
    expect(third.document1).not.toBe(first.document1);
    expect(await readFile(first.outputs.document1File, "utf8")).toBe(third.document1);
    expect(await readFile(path.join(first.outputs.runDirectory, "每日签到前端接口需求说明书.md"), "utf8")).toBe(first.document1);
    expect((await readdir(directory)).sort()).toEqual([
      projectFeatureFolder("mcp-requirements-only", "订单"), projectFeatureFolder(args.project, args.feature),
    ].sort());
    expect((await readdir(first.outputs.featureDirectory)).sort()).toEqual(["分析文件", "每日签到前端接口需求说明书.md"].sort());
    const wrong = await call("run_pipeline", { ...args, ...first.publication.updateTarget, feature: "另一个功能" }, true);
    expect(wrong.error.errorCode).toBe("INVALID_INPUT");
    const nested = await call("run_pipeline", { ...args, outputDirectory: first.outputs.featureDirectory }, true);
    expect(nested.error.errorCode).toBe("INVALID_INPUT");
    const queue = (await call("get_review_queue", first.reviewContext)).review;
    expect(queue.baseline).toBe(first.review.baseline);
    const item = queue.items[0];
    expect(item).toBeDefined();
    const confirmation = { ...first.reviewContext, baseline: queue.baseline, expectedRevision: queue.revision,
      confirmed: true, confirmedBy: "stage5-human", reason: "explicit test human decision", decisions: [{ id: item.id, action: "confirm" }] };
    const updated = (await call("submit_review", confirmation)).review;
    expect(updated.items[0].status).toBe("confirm");
    await call("submit_review", confirmation, true);
    const blocked = await call("run_pipeline", { ...args, prd: { url: "https://example.com/prd" } }, true);
    expect(blocked.error.errorCode).toBe("UNSUPPORTED_INPUT");
    await call("get_review_queue", { frontend: {} }, true);
  } finally {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("stage5-mcp-")) throw new Error("Unsafe MCP test cleanup");
    await rm(directory, { recursive: true, force: true });
  }
}
describe("stage5 MCP workflows", () => {
  it("runs cache/review and schema checks over real stdio", async () => {
    const client = new Client({ name: "stage5-stdio", version: "0.1.0" });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [path.resolve("packages/mcp-server/dist/index.js"), "--offline"], stderr: "pipe", env: { MCP_CONTEXT_MODE: "full" } });
    try { await client.connect(transport); await verify(client); }
    finally { await client.close(); }
  });
  it("runs cache/review and schema checks over Streamable HTTP", async () => {
    const listener = await startHttpServer({ port: 0, contextMode: "full", logger: createLogger(() => {}) });
    const client = new Client({ name: "stage5-http", version: "0.1.0" });
    try { await client.connect(new StreamableHTTPClientTransport(new URL(listener.url))); await verify(client); }
    finally { await client.close(); await listener.close(); }
  });
});
