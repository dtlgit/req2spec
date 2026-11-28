import { lstat, readFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import { unzipSync } from "fflate";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { AnalysisError, lineLoc, MAX_FILE_BYTES, sha256 } from "@req2spec/analysis-core";

export const REQUIREMENT_PARSER_VERSION = "office-3";
const MAX_OFFICE_BYTES = 16 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_CELLS = 50_000;
export interface RequirementDocument {
  fileName: string;
  format: "text" | "markdown" | "docx" | "xlsx" | "image-transcript";
  hash: string;
  text: string;
  locations: { loc: string; sourceLoc: string }[];
  warnings: string[];
  derivedFrom?: { imageRef: string; hash: string };
  inputPath?: string;
}

async function readOfficeFile(file: string) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Office input must be a regular, non-symlink file");
    if (stat.size > MAX_OFFICE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "Office input exceeds the 16 MiB limit");
    const bytes = await readFile(file);
    if (bytes.length > MAX_OFFICE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "Office input exceeds the 16 MiB limit");
    return bytes;
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError("INPUT_NOT_FOUND", "Unable to read the Office input file");
  }
}

function officeArchive(bytes: Uint8Array) {
  let entries = 0, total = 0;
  try {
    const files = unzipSync(bytes, { filter(entry) {
      if (++entries > 1000 || (total += entry.originalSize) > MAX_EXPANDED_BYTES) {
        throw new AnalysisError("INPUT_TOO_LARGE", "Office archive exceeds expansion or entry limits");
      }
      if (/\.(?:xml|rels)$/i.test(entry.name) && entry.originalSize > MAX_XML_BYTES) {
        throw new AnalysisError("INPUT_TOO_LARGE", "Office XML part exceeds the 8 MiB limit");
      }
      return true;
    } });
    if (Object.values(files).reduce((size, value) => size + value.length, 0) > MAX_EXPANDED_BYTES) {
      throw new AnalysisError("INPUT_TOO_LARGE", "Office archive exceeds expansion limits");
    }
    for (const [name, value] of Object.entries(files)) {
      if (/\.(?:xml|rels)$/i.test(name)) {
        if (value.length > MAX_XML_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "Office XML part exceeds limits");
        if (/<!DOCTYPE|<!ENTITY/i.test(new TextDecoder("utf-8", { fatal: true }).decode(value))) {
          throw new AnalysisError("UNSUPPORTED_INPUT", "Office XML declarations and custom entities are not supported");
        }
      }
    }
    return files;
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError("UNSUPPORTED_INPUT", "Invalid, encrypted or unsupported Office archive");
  }
}

type XmlNode = { [key: string]: XmlNode[] | Record<string, string> | string };
const children = (node: XmlNode, tag: string): XmlNode[] => Array.isArray(node[tag]) ? node[tag] as XmlNode[] : [];
const tagOf = (node: XmlNode) => Object.keys(node).find(key => key !== ":@") ?? "";
const attributes = (node: XmlNode) => (node[":@"] ?? {}) as Record<string, string>;
function parseXml(bytes: Uint8Array): XmlNode[] {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (XMLValidator.validate(text) !== true) throw new AnalysisError("UNSUPPORTED_INPUT", "Malformed Office XML");
  const tree = new XMLParser({
    preserveOrder: true, ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false,
    parseAttributeValue: false, trimValues: false,
  }).parse(text) as XmlNode[];
  const pending = tree.map(node => ({ node, depth: 0 }));
  let count = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > 100_000 || item.depth > 64) throw new AnalysisError("INPUT_TOO_LARGE", "Office XML exceeds node/depth limits");
    for (const value of Object.values(item.node)) if (Array.isArray(value)) {
      for (const node of value) pending.push({ node, depth: item.depth + 1 });
    }
  }
  return tree;
}
function descendants(nodes: XmlNode[], tag: string): XmlNode[] {
  return nodes.flatMap(node => tagOf(node) === tag ? [node] : descendants(children(node, tagOf(node)), tag));
}
function wordText(nodes: XmlNode[]): string {
  return nodes.map(node => {
    const tag = tagOf(node);
    if (tag === "#text") return String(node["#text"] ?? "");
    if (["del", "instrText", "pPr", "rPr", "tcPr", "tblPr", "tblGrid"].includes(tag)) return "";
    if (tag === "tab") return "\t";
    if (tag === "br" || tag === "cr") return "\n";
    return wordText(children(node, tag)) + (tag === "p" ? "\n" : "");
  }).join("");
}
const tableValue = (value: string) => value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/g, " / ");
const tableRow = (cells: string[]) => `| ${cells.map(tableValue).join(" | ")} |`;
function writer() {
  const lines: string[] = [], locations: RequirementDocument["locations"] = [];
  let size = 0;
  return {
    append(text: string, sourceLoc?: string) {
      size += Buffer.byteLength(text) + 1;
      if (size > MAX_FILE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "Normalized requirement text exceeds the 2 MiB limit");
      for (const line of text.split(/\r?\n/)) {
        lines.push(line);
        if (sourceLoc) locations.push({ loc: lineLoc(lines.length), sourceLoc });
      }
    },
    result: () => ({ text: lines.join("\n"), locations }),
  };
}
function readWord(files: Record<string, Uint8Array>) {
  const document = files["word/document.xml"];
  if (!document) throw new AnalysisError("UNSUPPORTED_INPUT", "DOCX is missing word/document.xml");
  const tree = parseXml(document);
  const body = descendants(tree, "body")[0];
  if (!body) throw new AnalysisError("UNSUPPORTED_INPUT", "DOCX has no document body");
  const output = writer(), warnings: string[] = [];
  const styles = new Map<string, string>();
  if (files["word/styles.xml"]) for (const style of descendants(parseXml(files["word/styles.xml"]), "style")) {
    const name = descendants(children(style, "style"), "name")[0];
    styles.set(attributes(style)["@_styleId"] ?? "", name ? attributes(name)["@_val"] ?? "" : "");
  }
  let paragraph = 0, table = 0, cells = 0;
  function blocks(nodes: XmlNode[]) {
    for (const node of nodes) {
      const tag = tagOf(node);
      if (tag === "p") {
        paragraph++;
        const content = children(node, "p");
        const text = wordText(content).trimEnd();
        const styleNode = descendants(content, "pStyle")[0];
        const style = styleNode ? attributes(styleNode)["@_val"] ?? "" : "";
        const level = /(?:heading|标题)\s*([1-6])/i.exec(styles.get(style) ?? style)?.[1];
        if (text.trim()) output.append(level ? `${"#".repeat(Math.min(Number(level) + 1, 6))} ${text}` : text, `段落 ${paragraph}`);
        output.append("");
      } else if (tag === "tbl") {
        table++;
        const rows = children(node, "tbl").filter(item => tagOf(item) === "tr");
        const data = rows.map(row => children(row, "tr").filter(item => tagOf(item) === "tc").flatMap(cell => {
          if (++cells > MAX_CELLS) throw new AnalysisError("INPUT_TOO_LARGE", "DOCX exceeds table cell limits");
          const spanNode = descendants(children(cell, "tc"), "gridSpan")[0];
          const span = spanNode ? Number(attributes(spanNode)["@_val"]) : 1;
          if (!Number.isInteger(span) || span < 1 || span > 256) throw new AnalysisError("INPUT_TOO_LARGE", "DOCX table column span exceeds limits");
          return [wordText(children(cell, "tc")).trimEnd(), ...Array<string>(span - 1).fill("")];
        }));
        const width = Math.max(0, ...data.map(row => row.length));
        if (width > 256) throw new AnalysisError("INPUT_TOO_LARGE", "DOCX table exceeds column limits");
        for (const [index, row] of data.entries()) {
          output.append(tableRow([...row, ...Array<string>(width - row.length).fill("")]), `表格 ${table}，行 ${index + 1}`);
          if (index === 0) output.append(tableRow(Array<string>(width).fill("---")));
        }
        output.append("");
        if (descendants(children(node, "tbl"), "vMerge").length || descendants(children(node, "tbl"), "tbl").length) {
          warnings.push(`DOCX 表格 ${table} 含纵向合并或嵌套表格，文本已保留，字段归属需核对。`);
        }
      } else blocks(children(node, tag));
    }
  }
  blocks(children(body, "body"));
  if (descendants(tree, "drawing").length || descendants(tree, "pict").length) warnings.push("DOCX 含图片/绘图，未做 OCR，图中需求需补充文本。");
  if (descendants(tree, "del").length || descendants(tree, "ins").length) warnings.push("DOCX 含修订，采用当前文本（保留插入、排除删除），未确认修订是否已接受。");
  if (descendants(tree, "altChunk").length) warnings.push("DOCX 含嵌入式外部内容，未读取，需提供文本导出。");
  if (Object.keys(files).some(name => /^word\/(?:header|footer|footnotes|endnotes)\d*\.xml$/.test(name))) {
    warnings.push("DOCX 页眉、页脚及脚注/尾注未作为正文解析，相关需求需核对。");
  }
  return { ...output.result(), warnings };
}
function excelText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return String(value);
  if ("richText" in value) return value.richText.map(run => run.text).join("");
  if ("hyperlink" in value) return value.text;
  if ("formula" in value || "sharedFormula" in value) return excelText(value.result ?? null);
  if ("error" in value) return value.error;
  return "";
}
async function readExcel(bytes: Uint8Array) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const output = writer(), warnings: string[] = [];
  let cells = 0;
  for (const sheet of workbook.worksheets) {
    output.append(`## ${sheet.name.replace(/\r?\n/g, " ")}`, `工作表「${sheet.name}」`);
    const rows: { number: number; values: string[] }[] = [];
    sheet.eachRow(row => {
      const values: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, column) => {
        if (cell.value === null || cell.value === undefined || cell.isMerged && cell.master.address !== cell.address) return;
        if (++cells > MAX_CELLS || row.number > 5000 || column > 256) throw new AnalysisError("INPUT_TOO_LARGE", "XLSX exceeds row, column or cell limits");
        while (values.length < column) values.push("");
        values[column - 1] = excelText(cell.value);
        if (typeof cell.value === "object" && ("formula" in cell.value || "sharedFormula" in cell.value)) {
          const formula = cell.formula;
          warnings.push(`XLSX ${sheet.name}!${cell.address} 公式 ${formula} 未执行，${cell.result === undefined ? "缺少缓存结果" : "仅使用缓存结果，可能过期"}。`);
        }
      });
      if (values.length) rows.push({ number: row.number, values });
    });
    const width = Math.max(0, ...rows.map(row => row.values.length));
    for (const [index, row] of rows.entries()) {
      const end = sheet.getRow(row.number).getCell(width).address;
      output.append(tableRow([...row.values, ...Array<string>(width - row.values.length).fill("")]), `工作表「${sheet.name}」!A${row.number}:${end}`);
      if (index === 0) output.append(tableRow(Array<string>(width).fill("---")));
    }
    if (!rows.length) warnings.push(`XLSX 工作表「${sheet.name}」没有可读取的单元格需求。`);
    if (sheet.state !== "visible") warnings.push(`XLSX 工作表「${sheet.name}」为隐藏表，已纳入需求文本，适用范围需核对。`);
    if (sheet.getImages().length) warnings.push(`XLSX 工作表「${sheet.name}」含图片，未做 OCR，图中需求需补充文本。`);
    if (sheet.hasMerges) warnings.push(`XLSX 工作表「${sheet.name}」含合并单元格，仅保留主单元格内容，不自动推断子行归属。`);
    output.append("");
  }
  return { ...output.result(), warnings };
}

export async function readOfficeRequirement(file: string, fileName: string, format: "docx" | "xlsx"): Promise<RequirementDocument> {
  const bytes = await readOfficeFile(file);
  const files = officeArchive(bytes);
  try {
    if (Object.keys(files).some(name => /vbaProject\.bin$/i.test(name))) throw new AnalysisError("UNSUPPORTED_INPUT", "Macro-enabled Office input is not supported");
    if (format === "xlsx" && !files["xl/workbook.xml"]) throw new AnalysisError("UNSUPPORTED_INPUT", "XLSX is missing xl/workbook.xml");
    const parsed = format === "docx" ? readWord(files) : await readExcel(bytes);
    if (!parsed.text.trim()) parsed.warnings.push("Office 文档没有可读取的正文需求，请提供文本。");
    return { fileName, format, hash: sha256(bytes), ...parsed };
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError("UNSUPPORTED_INPUT", "Unable to parse the Office requirement document");
  }
}
