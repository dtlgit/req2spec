import path from "node:path";
import { access, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { pipelineInputSchema } from "../packages/workflow-core/src/pipeline.js";

const root = path.resolve(".");
async function document(name: string) {
  return readFile(path.join(root, name), "utf8");
}

describe("project documentation ownership", () => {
  it("keeps the central documents concise", async () => {
    // Anti-bloat thresholds, not targets: AGENT.md carries the rules that used to live in skills/references,
    // so its budget is larger; both caps only stop the two carriers from absorbing further reference material.
    const limits = new Map([
      // Query-first/source-gap gates add blocking rules to the single spec carrier, not reference material.
      ["AGENT.md", 14_500],
      ["README.md", 6_000],
    ]);
    for (const [name, limit] of limits) {
      const markdown = await document(name);
      expect(Array.from(markdown).length).toBeLessThanOrEqual(limit);
    }
  });

  it("keeps architecture, incremental rules and output specifications in AGENT.md", async () => {
    const agent = await document("AGENT.md");
    for (const heading of ["项目架构", "增量优化规则", "输出格式规范"]) {
      expect(agent).toContain(heading);
    }
    for (const requirement of ["文档说明", "接口需求总览", "前端交互与接口映射",
      "请求参数", "响应参数", "qualityMode", "checks-passed",
      "businessAnalysis", "camelCase", "known-items-accounted", "dataNeeds",
      "fieldPaths", "$item", "column/columns", "undeclaredRequirements",
      "sourceLabel", "confirmed: true", "not-measured", "独立验收集"]) {
      expect(agent).toContain(requirement);
    }
    const readme = await document("README.md");
    expect(readme).toContain("[AGENT.md](./AGENT.md)");
    for (const step of ["安装", "接入 MCP", "准备输入", "生成与核查", "更新产物", "CLI 批量运行"]) {
      expect(readme).toContain(step);
    }
    expect(readme).not.toMatch(/^## .*项目架构/m);
    expect(readme).not.toMatch(/^## .*输出格式规范/m);
    for (const requirement of ["MCP_ARTIFACT_DIRECTORY", "React/TSX", "existingFeatureDirectory",
      "outputs.outputRootDirectory", "metrics.frontend.baseline.json", "frontend-0.1"]) {
      expect(readme).toContain(requirement);
    }
    for (const markdown of [agent, readme]) {
      expect(markdown).not.toMatch(/\]\([^)]*docs\/(?:field-quality|accuracy-tuning|framework-support)\.md/);
    }
    const skill = await document("skills/interface-contract-analysis/SKILL.md");
    expect(skill).toContain("AGENT.md");
    expect(skill).toContain("README.md");
    expect(skill).not.toMatch(/references\//);
  });

  it("removes superseded pages instead of keeping copies of the central documents", async () => {
    for (const name of ["docs/field-quality.md", "docs/accuracy-tuning.md", "docs/framework-support.md",
      "docs/contract-schema-v0.1.md", "docs/stage-1-acceptance.md", "docs/stage-2-development.md",
      "docs/stage-3-development.md", "docs/stage-4-development.md", "docs/stage-5-development.md",
      "docs/architecture-upgrade-v0.2.md"]) {
      await expect(access(path.join(root, name))).rejects.toThrow();
    }
  });

  it("keeps central, redirect and example README links resolvable", async () => {
    for (const name of ["AGENT.md", "README.md",
      "skills/interface-contract-analysis/SKILL.md", "golden/README.md",
      "examples/integration/README.md", "examples/frontend-needs/README.md"]) {
      const markdown = await document(name);
      const base = pathToFileURL(path.join(root, name));
      const links = [...markdown.matchAll(/\]\(([^)]+)\)/g)]
        .map(([, target]) => new URL(target!, base))
        .filter(target => target.protocol === "file:");
      // SKILL.md is copied into projects, so it names the packaged AGENT.md in prose instead of linking.
      if (!name.endsWith("SKILL.md")) expect(links.length).toBeGreaterThan(0);
      for (const target of links) {
        await expect(access(fileURLToPath(target))).resolves.toBeUndefined();
        if (target.hash) {
          const linked = await readFile(fileURLToPath(target), "utf8");
          const headings = [...linked.matchAll(/^#{1,6} (.+)$/gm)]
            .map(([, heading]) => heading!.replaceAll(".", "").replaceAll(" ", "-"));
          expect(headings).toContain(decodeURIComponent(target.hash.slice(1)));
        }
      }
    }
  });

  it("uses valid JSON and current pipeline inputs in the README examples", async () => {
    const markdown = await document("README.md");
    const examples = [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)]
      .map(match => JSON.parse(match[1]!) as Record<string, unknown>);
    expect(examples).toHaveLength(3);
    for (const example of examples) {
      if (example.pipeline) {
        expect(pipelineInputSchema.safeParse(example.pipeline).success).toBe(true);
      } else if (example.project) {
        expect(pipelineInputSchema.safeParse(example).success).toBe(true);
      } else {
        expect(example).toHaveProperty("mcpServers.req2spec.command", "node");
        expect(example).toHaveProperty("mcpServers.req2spec.env.MCP_OFFLINE", "1");
      }
    }
  });

  it("includes guidance, output templates and linked client configuration in releases", async () => {
    const manifest = JSON.parse(await document("package.json")) as { files: string[] };
    expect(manifest.files).toEqual(expect.arrayContaining([
      "AGENT.md", "README.md", "templates/", "examples/mcp-client.stdio.json",
      "skills/",
    ]));
  });
});
