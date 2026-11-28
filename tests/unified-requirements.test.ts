import { access, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { zipSync, strToU8 } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ingestPrd, readPrdSnapshot } from "../packages/prd-parser/src/index.js";
import { buildContract, buildCoverage } from "../packages/contract-builder/src/index.js";
import { runPipeline, runWorkflow, pipelineInputSchema } from "../packages/workflow-core/src/index.js";

const folders: string[] = [];
async function temporary() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "requirements-"));
  folders.push(directory);
  return directory;
}
afterEach(async () => {
  for (const directory of folders.splice(0)) {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("requirements-")) {
      throw new Error("Unsafe test cleanup");
    }
    await rm(directory, { recursive: true, force: true });
  }
});

const markdown = `# 产品管理
## 查询产品列表
展示产品列表和分页。
### 请求参数
| 参数 | 类型 | 必填 | 说明 | 示例 |
|---|---|---|---|---|
| page | int | 否 | 页码 | 1 |
### 响应参数
| 参数 | 类型 | 必返 | 说明 | 示例 |
|---|---|---|---|---|
| total | int | 是 | 总数 | 12 |
`;

function docxXml() {
  const p = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
  const row = (values: string[]) => `<w:tr>${values.map(cell).join("")}</w:tr>`;
  const table = (values: string[][]) => `<w:tbl>${values.map(row).join("")}</w:tbl>`;
  return `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${p("产品管理", "Title")}${p("查询产品列表", "Heading1")}${p("展示产品列表和分页。")}
${p("请求参数", "Heading2")}${table([["参数", "类型", "必填", "说明"], ["page", "int", "否", "页码"]])}
${p("响应参数", "Heading2")}${table([["参数", "类型", "必返", "说明"], ["total", "int", "是", "总数"]])}
</w:body></w:document>`;
}
async function officeWord(directory: string) {
  const file = path.join(directory, "产品需求.docx");
  await writeFile(file, zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "word/document.xml": strToU8(docxXml()),
  }));
  return file;
}

describe("unified requirements with optional Demo", () => {
  it("exports the same exclusive requirement choice to JSON Schema", async () => {
    const artifact = JSON.parse(await readFile(new URL("../schemas/pipeline-input.v0.1.schema.json", import.meta.url), "utf8"));
    expect(artifact).toEqual(z.toJSONSchema(pipelineInputSchema, { io: "input" }));
    const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
    addFormats(ajv);
    const validate = ajv.compile(artifact);
    const valid = [
      { project: "x", requirements: { text: "需要查询订单" } },
      { project: "x", prd: { text: "旧配置" }, demo: { path: "demo" } },
    ];
    const invalid = [
      { project: "x" },
      { project: "x", prd: { text: "旧配置" }, requirements: { text: "新配置" } },
    ];
    for (const input of valid) {
      expect(pipelineInputSchema.safeParse(input).success).toBe(true);
      expect(validate(input), JSON.stringify(validate.errors)).toBe(true);
    }
    for (const input of invalid) {
      expect(pipelineInputSchema.safeParse(input).success).toBe(false);
      expect(validate(input)).toBe(false);
    }
  });

  it("keeps the document 1 structure and parameters for requirements-only Markdown", async () => {
    const directory = await temporary();
    const input = { project: "product", feature: "产品", requirements: { text: markdown }, outputDirectory: directory };
    const first = await runWorkflow({ pipeline: input }), second = await runWorkflow({ pipeline: input });
    const { result } = first;
    expect(result.frontend.meta.demoHash).toBeUndefined();
    expect(result.coverage.demoHash).toBeUndefined();
    expect(result.document1).toContain("依据：需求材料（未取得实现证据）");
    expect(result.document1).toContain('"page": 1');
    expect(result.document1).toContain('"total": 12');
    expect(result.document1).toContain("未取得实现证据，仅记录需求来源");
    expect(result.document1.match(/^## .+$/gm)?.slice(0, 3)).toEqual(["## 文档说明", "## 接口需求总览", "## 前端交互与接口映射"]);
    expect(result.frontend.endpoints[0]?.usage).toEqual([]);
    expect(result.apiInventory.length).toBeGreaterThan(0);
    expect(second.result.cache.misses).toEqual([]);
    expect(second.result.publication?.document1.status).toBe("unchanged");
    expect(second.result.outputs?.featureDirectory).toBe(first.result.outputs?.featureDirectory);
  });

  it("accepts prose via evidence-bound business analysis without inventing usage", async () => {
    const prd = await ingestPrd({ text: "需要查询订单，返回订单总数。" });
    const quote = prd.sections[0]!.evidence;
    const input = { project: "orders", prd, businessAnalysis: {
      prdHash: prd.hash, requirements: [{
        id: "orders", name: "查询订单", operation: "read" as const, disposition: "api" as const,
        reason: "订单查询", evidence: [quote], targets: [], fields: [{
          scope: "orders", path: ["total"], type: "int" as const, required: null, nullable: false, enum: [],
          desc: "订单总数", role: "display" as const, source: "prd" as const, direction: "response" as const,
          evidence: quote, confidence: 0.6, usage: [], design: { sourceLabel: "订单总数", reason: "英文技术名建议" },
        }],
      }],
    } };
    const contract = buildContract(input);
    expect(contract.meta.demoHash).toBeUndefined();
    expect(contract.endpoints[0]?.response.fields[0]?.name).toBe("total");
    expect(contract.endpoints[0]?.usage).toEqual([]);
    expect(buildCoverage({ contract, prd }).apiInventory[0]?.requirementStatus).toBe("prd-only");
    expect(() => buildContract({ ...input, businessAnalysis: { ...input.businessAnalysis, demoHash: prd.hash } })).toThrow();
    expect(() => buildContract({ ...input, businessAnalysis: {
      ...input.businessAnalysis, requirements: input.businessAnalysis.requirements.map(requirement => ({
        ...requirement, evidence: [{ ...quote, quote: "不存在的需求" }],
      })),
    } })).toThrow();
  });

  it("publishes one requirements-driven contract without claiming Demo coverage", async () => {
    const directory = await temporary();
    const result = await runPipeline({ project: "product", requirements: { text: markdown },
      outputDirectory: directory });
    expect(result).not.toHaveProperty("document2");
    expect(result.timings.parse + result.timings.build + result.timings.render).toBeLessThanOrEqual(result.durationMs + 3);
    expect(result.quality.summary.accuracyClaim).toBe("not-measured");
    expect(result.frontend.endpoints[0]?.request.fields.some(field => field.name === "page")).toBe(true);
    expect(result.document1).not.toContain("Demo 源码");
  });

  it("leaves no output folders behind when the run is rejected", async () => {
    const directory = await temporary();
    const outputDirectory = path.join(directory, "out");
    await expect(runPipeline({ project: "product", requirements: { text: markdown }, outputDirectory,
      businessAnalysis: { prdHash: `sha256:${"a".repeat(64)}`, requirements: [] } }))
      .rejects.toThrow(/stale/);
    await expect(access(path.join(outputDirectory, "product-product"))).rejects.toThrow();
    await expect(access(outputDirectory)).rejects.toThrow();
  });

  it("normalizes DOCX paragraphs/tables and links original positions without fake line numbers", async () => {
    const directory = await temporary(), file = await officeWord(directory);
    const prd = await ingestPrd({ path: file });
    expect(prd.sourceDocuments?.[0]).toMatchObject({ file: "产品需求.docx", format: "docx" });
    expect(prd.sourceDocuments?.[0]?.locations.some(item => item.sourceLoc === "表格 1，行 2")).toBe(true);
    expect(prd.needs?.some(need => need.name === "查询产品列表")).toBe(true);
    expect(prd.fields.map(field => field.path[0])).toEqual(["page", "total"]);
    const result = await runWorkflow({ pipeline: { project: "word-product", requirements: { path: file },
      outputDirectory: path.join(directory, "output") } });
    expect(result.result.document1).toContain("产品需求.docx:表格 1，行 2");
    expect(result.result.document1).toContain('"page": 1');
    expect(result.result.document1).not.toMatch(/产品需求\.docx:L\d+>\)/);
    expect(result.result.coverage.inventory).toContainEqual(expect.objectContaining({ file: "产品需求.docx", status: "analyzed" }));
  });

  it("retains XLSX sheet coordinates, merged-cell/formula warnings and multiple input scopes", async () => {
    const directory = await temporary(), file = path.join(directory, "产品需求.xlsx");
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("查询产品列表");
    sheet.addRow(["方向", "参数", "类型", "必填", "说明", "示例"]);
    sheet.addRow(["请求", "page", "int", "否", "页码", 1]);
    sheet.addRow(["响应", "total", "int", "是", "总数", 12]);
    sheet.getCell("G3").value = { formula: "1+1", result: 2 };
    sheet.mergeCells("A5:B5");
    sheet.getCell("A5").value = "合并内容";
    const hidden = book.addWorksheet("补充要求");
    hidden.state = "hidden";
    hidden.getCell("A1").value = "需要导出";
    await book.xlsx.writeFile(file);
    const prd = await ingestPrd({ path: file });
    expect(prd.sourceDocuments?.[0]?.locations.some(item => item.sourceLoc.includes("查询产品列表」!A2:G2"))).toBe(true);
    expect(prd.fields.some(field => field.path[0] === "page" && field.direction === "request")).toBe(true);
    expect(prd.fields.some(field => field.path[0] === "total" && field.direction === "response")).toBe(true);
    expect(prd.unknowns.join("\n")).toMatch(/公式|合并单元格|隐藏表/);
    const snapshot = await readPrdSnapshot({ sources: [{ path: file }, { text: markdown, fileName: "补充.md" }] });
    const multi = await ingestPrd({ sources: [{ path: file }, { text: markdown, fileName: "补充.md" }] });
    expect(snapshot.hash).toBe(multi.hash);
    expect(multi.sourceDocuments?.map(source => source.file)).toEqual(["产品需求.xlsx", "补充.md"]);
    expect(multi.needs?.map(need => need.key).every(key => key.startsWith("source:"))).toBe(true);
    await expect(ingestPrd({ sources: [{ text: markdown, fileName: "A.md" }, { text: markdown, fileName: "a.md" }] })).rejects.toThrow(/unique/);
    const result = await runPipeline({ project: "excel-product", requirements: { path: file }, outputDirectory: path.join(directory, "output") });
    expect(result.document1).toContain("产品需求.xlsx:");
    expect(result.document1).toContain('"page": 1');
    expect(result.document1).toContain('"total": 12');
    expect(result.document1).not.toMatch(/产品需求\.xlsx:L\d+>\)/);
  });

  it("keeps mixed-source evidence links distinct and escapes fragment characters in filenames", async () => {
    const directory = await temporary();
    const first = path.join(directory, "产品#一.md");
    const second = path.join(directory, "产品二.md");
    await writeFile(first, markdown);
    await writeFile(second, markdown.replaceAll("产品列表", "订单列表").replaceAll("page", "offset").replaceAll("total", "count"));
    const result = await runPipeline({ project: "multiple", requirements: { sources: [{ path: first }, { path: second }] },
      outputDirectory: path.join(directory, "output") });
    expect(result.document1).toContain("产品\\#一.md:L");
    expect(result.document1).toContain("产品二.md:L");
    expect(result.document1).toContain("%23%E4%B8%80.md");
    expect(result.document1).toContain('"page": 1');
    expect(result.document1).toContain('"count": 12');
    expect(result.frontend.endpoints).toHaveLength(2);
  });

  it("keeps update location when a Demo is added and rejects ambiguous requirement inputs", async () => {
    const directory = await temporary();
    const initial = await runWorkflow({ pipeline: { project: "product", feature: "产品",
      requirements: { text: markdown }, outputDirectory: directory } });
    const updated = await runWorkflow({ pipeline: {
      project: "product", feature: "产品", requirements: { text: markdown },
      demo: { path: path.resolve("fixtures/stage-2/product-crud/demo") },
      existingFeatureDirectory: initial.result.outputs!.featureDirectory,
    } });
    expect(updated.result.outputs?.document1File).toBe(initial.result.outputs?.document1File);
    expect(updated.result.frontend.meta.demoHash).toMatch(/^sha256:/);
    expect(updated.result.document1).not.toContain("未提供 Demo");
    expect(updated.result.cache.hits).toContain("prd");
    expect(updated.result.cache.misses).toContain("demo");
    expect(await readFile(initial.result.outputs!.document1File, "utf8")).toBe(updated.result.document1);
    expect(pipelineInputSchema.safeParse({ project: "x" }).success).toBe(false);
    expect(pipelineInputSchema.safeParse({ project: "x", prd: { text: "x" }, requirements: { text: "y" } }).success).toBe(false);
  });

  it("rejects binary disguise, unsafe Office files and ambiguous source names", async () => {
    const directory = await temporary(), bad = path.join(directory, "broken.docx");
    await writeFile(bad, "not an Office archive");
    await expect(ingestPrd({ path: bad })).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    const link = path.join(directory, "linked.docx");
    await symlink(bad, link, "file");
    await expect(ingestPrd({ path: link })).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    const legacy = path.join(directory, "old.doc");
    await writeFile(legacy, "legacy");
    await expect(ingestPrd({ path: legacy })).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    await expect(ingestPrd({ text: "PK\u0003\u0004content" })).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    const huge = path.join(directory, "huge.docx");
    await writeFile(huge, zipSync({ "word/document.xml": strToU8("<w:document/>"), "filler": new Uint8Array(33 * 1024 * 1024) }));
    await expect(ingestPrd({ path: huge })).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
    await expect(ingestPrd({ sources: [{ text: "a", fileName: "../escape.md" }] })).rejects.toThrow();
  });
});
