import path from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import type { RootContent, Table } from "mdast";
import { z } from "zod";
import {
  AnalysisError, inferOperation, lineLoc, MAX_FILE_BYTES, operationLabels, prdAnalysisSchema, readTextFile, readPublicTextUrl, sha256,
  type Observation, type PrdAnalysis, type RequestHint,
} from "@req2spec/analysis-core";
import { readOfficeRequirement, REQUIREMENT_PARSER_VERSION, type RequirementDocument } from "./office.js";
import { IMAGE_PARSER_VERSION, MAX_IMAGES, MAX_IMAGE_TOTAL_BYTES, readImageSource, type ImageSource } from "./image.js";
import { extractUiModel, mergeUiModels, uiNeeds } from "./ui-model.js";

const fileNameSchema = z.string().min(1).max(255).regex(/^(?!\.{1,2}$)[^/\\:*?"<>|\x00-\x1f]+$/);
const imageRefSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const transcriptRegionSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  x: z.number().int().nonnegative(), y: z.number().int().nonnegative(),
  w: z.number().int().positive(), h: z.number().int().positive(),
  label: z.string().trim().min(1).max(200).optional(),
});
export const transcriptSourceSchema = z.strictObject({
  imageRef: imageRefSchema,
  hash: imageRefSchema,
  text: z.string().min(1).max(MAX_FILE_BYTES),
  fileName: fileNameSchema.optional(),
  regions: z.array(transcriptRegionSchema).max(64).default([]),
});
export const requirementSourceSchema = z.union([
  z.strictObject({ text: z.string().min(1).max(MAX_FILE_BYTES), fileName: fileNameSchema.optional() }),
  z.strictObject({ path: z.string().min(1) }),
  z.strictObject({ url: z.url() }),
  z.strictObject({ image: z.string().min(1) }),
  z.strictObject({ transcript: transcriptSourceSchema }),
]);
export const prdInputSchema = z.union([
  requirementSourceSchema,
  z.strictObject({ sources: z.array(requirementSourceSchema).min(1).max(16) }),
]);
export type PrdInput = z.infer<typeof prdInputSchema>;

export { isPublicAddress } from "@req2spec/analysis-core";
export { REQUIREMENT_PARSER_VERSION } from "./office.js";
export { IMAGE_PARSER_VERSION } from "./image.js";

export async function readPrdUrl(input: string) {
  const text = await readPublicTextUrl(input, "PRD");
  if (/^\s*(?:<!doctype html|<html)/i.test(text)) {
    throw new AnalysisError("UNSUPPORTED_INPUT", "PRD URL returned a web page; provide the raw Markdown/text export");
  }
  return text;
}

function category(heading: string, text = ""): PrdAnalysis["sections"][number]["category"] {
  if (/^(请求(?:参数|字段|示例|结构(?:示例)?)?|入参|request(?: parameters?| example| body)?|input)$/i.test(heading.trim())) return "request";
  if (/^(响应(?:参数|字段|示例|结构(?:示例)?)?|返回(?:参数|字段|结构)?|出参|response(?: parameters?| example| body)?|output)$/i.test(heading.trim())) return "response";
  if (/校验|验证|validation|rules?/i.test(heading)) return "validation";
  if (/异常|失败|错误|exception|error/i.test(heading)) return "exception";
  if (/页面|首页|screen|page|home/i.test(heading)) return "screen";
  if (/实体|模型|entity|model|字段/i.test(heading)) return "entity";
  if (/流程|flow|journey/i.test(heading)) return "flow";
  const operation = inferOperation(heading);
  if (operation) return operation === "read" ? "query" : "action";
  if (/提交|签到|抽奖|预约|action|submit|sign.in|reservation/i.test(heading)) return "action";
  // Without markdown headings a section is a screen region or a control row, not a titled chapter.
  if (text) {
    if (/按钮|点击|提交|取消|保存|应用/.test(text)) return "action";
    if (/[☐☑◉○●◎✓]|单选框|复选框|勾选|开关|下拉|输入框|选项/.test(text)) return "entity";
    if (/弹窗|对话框|面板|页面|页签|入口/.test(text)) return "screen";
  }
  return "unknown";
}
// A transcript/plain-text source has no headings: use the region's own first line as the section name.
function derivedHeading(text: string) {
  const line = text.split(/\r?\n/).map(item => item.replace(/^原文：/, "").trim())
    .find(item => item && !item.startsWith("[IMAGE") && !item.startsWith("不确定："));
  if (!line) return undefined;
  const label = line.replace(/^[☐☑◉○●✓·\-\s]+/, "").split("　")[0]!.trim();
  return label ? label.slice(0, 24) : undefined;
}

const CONTROL_MARK = /[☐☑◉○●◎✓]/;
function mergeLoc(left: string, right: string) {
  const start = /^L(\d+)/.exec(left)?.[1];
  const end = /-(\d+)$/.exec(right)?.[1] ?? /^L(\d+)/.exec(right)?.[1];
  return start && end ? `L${start}-${end}` : left;
}
// Visual regions are not business units: a group label and the controls under it form one section.
// Quotes and locs are merged, so each control stays traceable inside the group.
function mergeRegionGroups(sections: PrdAnalysis["sections"]) {
  const merged: PrdAnalysis["sections"] = [];
  let group: PrdAnalysis["sections"][number] | undefined;
  for (const section of sections) {
    if (CONTROL_MARK.test(section.text) && group) {
      group.text = `${group.text}\n${section.text}`;
      const loc = mergeLoc(group.evidence.loc, section.evidence.loc);
      group.evidence = group.evidence.type === "prd" && section.evidence.type === "prd"
        ? { ...group.evidence, loc, quote: `${group.evidence.quote}\n${section.evidence.quote}` }
        : { ...group.evidence, loc };
      group.category = category(group.heading, group.text);
      continue;
    }
    merged.push(section);
    group = !CONTROL_MARK.test(section.text) && section.heading.length <= 12 ? section : undefined;
  }
  return merged.map((section, index) => ({ ...section, id: `PRD-${String(index + 1).padStart(3, "0")}` }));
}

function endpointIn(text: string, file: string, evidence: RequestHint["evidence"]): RequestHint | undefined {
  const match = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^?#\s`|]*)/i.exec(text);
  if (!match) return undefined;
  const method = match[1]!.toUpperCase() as RequestHint["method"];
  const route = match[2]!;
  return { key: `${method} ${route}`, name: text, method, path: route, file, screen: text, inputScopes: [], responseScopes: [], evidence };
}

function tableFields(table: Table, context: { heading: string; scope: string; direction: Observation["direction"]; file: string; lines: string[]; unknowns: string[] }) {
  const [header, ...rows] = table.children;
  if (!header) return [];
  const names = header.children.map(cell => toString(cell).trim().toLowerCase().replace(/\s+/g, ""));
  const column = (aliases: string[]) => names.findIndex(name => aliases.includes(name));
  const nameCol = column(["字段", "字段名", "字段名称", "参数", "参数名", "参数名称", "属性", "属性名", "field", "fieldname", "name", "parameter", "parametername", "property"]);
  if (nameCol < 0) return [];
  const directionCol = column(["方向", "请求/响应", "请求或响应", "direction"]);
  const typeCol = column(["类型", "type"]);
  const requiredCol = column(["必填", "required", "是否必填", "必返", "是否必返"]);
  const descCol = column(["说明", "描述", "desc", "description"]);
  const roleCol = column(["前端用途", "用途", "role"]);
  const locationCol = column(["位置", "location", "in"]);
  const nullableCol = column(["可空", "nullable"]);
  const enumCol = column(["枚举", "enum"]);
  const exampleCol = column(["示例", "示例值", "example"]);
  const fields: Observation[] = [];
  for (const row of rows) {
    const cells = row.children.map(cell => toString(cell).trim());
    const name = cells[nameCol] ?? "";
    const directionLabel = (cells[directionCol] ?? "").toLowerCase();
    const direction: Observation["direction"] = /^(?:请求|入参|request|input)$/.test(directionLabel) ? "request"
      : /^(?:响应|返回|出参|response|output)$/.test(directionLabel) ? "response" : context.direction;
    if (directionLabel && direction === "unknown") {
      context.unknowns.push(`PRD ${context.file}:${lineLoc(row.position?.start.line ?? 1)} 字段“${name}”的方向“${directionLabel}”待核对。`);
    }
    const parts = name.replaceAll("[]", ".$item").split(".");
    if (!parts.every(part => /^(?:[A-Za-z_][A-Za-z0-9_-]*|\$item)$/.test(part))) {
      context.unknowns.push(`PRD ${context.file}:${lineLoc(row.position?.start.line ?? 1)} 字段“${name || "未命名"}”无法解析为参数路径，未生成字段。`);
      continue;
    }
    const rawType = (cells[typeCol] ?? "").toLowerCase();
    const type: Observation["type"] = /^(int|integer|long)$/.test(rawType) ? "int"
      : /^(float|double|number)$/.test(rawType) ? "number"
        : /^(bool|boolean)$/.test(rawType) ? "boolean"
          : /^array|.*\[\]$/.test(rawType) ? "array"
            : /^(object|json)$/.test(rawType) ? "object" : /^(string|str|text|date|datetime)$/.test(rawType) ? "string" : "unknown";
    const rawRole = cells[roleCol] ?? "";
    const role: Observation["role"] = /filter|筛选|查询/.test(rawRole) ? "filter"
      : /pagination|分页/.test(rawRole) ? "pagination" : /state|状态/.test(rawRole) ? "state"
        : /auth|鉴权/.test(rawRole) ? "auth" : direction === "request" ? "submit" : "display";
    const rawRequired = (cells[requiredCol] ?? "").toLowerCase();
    const required = /^(true|yes|是|必填|必返|1)$/.test(rawRequired) ? true : /^(false|no|否|可选|0)$/.test(rawRequired) ? false : null;
    const location = cells[locationCol];
    const line = row.position?.start.line ?? 1;
    const evidence = { type: "prd" as const, file: context.file, loc: lineLoc(line), quote: context.lines[line - 1]!.trim() };
    let values: Observation["enum"] = [];
    const rawEnum = cells[enumCol];
    if (rawEnum) {
      try {
        const parsed: unknown = JSON.parse(rawEnum);
        if (Array.isArray(parsed) && parsed.every(value => value === null || ["string", "number", "boolean"].includes(typeof value))) values = parsed;
      } catch { /* Non-JSON enum prose remains in section evidence, never guessed. */ }
      if (!values.length && rawEnum !== "[]") context.unknowns.push(`PRD ${context.file}:${lineLoc(line)} ${name} 的枚举声明未解析，保留原文待核对。`);
    }
    if (location && !["path", "query", "body", "header", "cookie"].includes(location)) {
      context.unknowns.push(`PRD ${context.file}:${lineLoc(line)} ${name} 的参数位置“${location}”未解析，待核对。`);
    }
    const rawNullable = (cells[nullableCol] ?? "").toLowerCase();
    if (rawNullable && !/^(true|false|yes|no|是|否|0|1)$/.test(rawNullable)) {
      context.unknowns.push(`PRD ${context.file}:${lineLoc(line)} ${name} 的可空性未解析，待核对。`);
    }
    let example: Observation["example"];
    const rawExample = cells[exampleCol];
    if (rawExample) {
      try {
        const parsed: unknown = JSON.parse(rawExample);
        if (parsed === null && /^(true|yes|是|1)$/.test((cells[nullableCol] ?? "").toLowerCase())
          || type === "string" && typeof parsed === "string"
          || type === "int" && typeof parsed === "number" && Number.isInteger(parsed)
          || type === "number" && typeof parsed === "number"
          || type === "boolean" && typeof parsed === "boolean"
          || type === "array" && Array.isArray(parsed)
          || type === "object" && parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) example = parsed as Observation["example"];
      } catch {
        if (type === "string") example = rawExample;
      }
      if (example === undefined) context.unknowns.push(`PRD ${context.file}:${lineLoc(line)} ${name} 的示例未解析或与声明类型不一致，待核对。`);
    }
    fields.push({
      scope: context.scope, path: parts, type, required,
      nullable: /^(true|yes|是|1)$/.test((cells[nullableCol] ?? "").toLowerCase()),
      enum: values, desc: cells[descCol] ?? "", role, source: "prd", evidence,
      ...(example === undefined ? {} : { example }),
      confidence: type === "unknown" ? 0.6 : 0.95, usage: [], direction,
      ...(["path", "query", "body", "header", "cookie"].includes(location ?? "") ? { location: location as NonNullable<Observation["location"]> } : {}),
    });
    if (example !== null && typeof example === "object") {
      fields.push(...jsonFields({ sample: example }, { scope: context.scope, direction, evidence, unknowns: context.unknowns })
        .filter(field => field.path.length > 1).map(field => ({ ...field, path: [...parts, ...field.path.slice(1)] })));
    }
  }
  return fields;
}

type JsonValue = z.infer<ReturnType<typeof z.json>>;
function jsonFields(value: JsonValue, context: {
  scope: string; direction: Observation["direction"]; evidence: Observation["evidence"]; unknowns: string[];
}) {
  const fields = new Map<string, Observation>();
  function walk(item: JsonValue, path: string[]) {
    const type: Observation["type"] = item === null ? "unknown" : Array.isArray(item) ? "array"
      : typeof item === "object" ? "object" : typeof item === "number" ? Number.isInteger(item) ? "int" : "number" : typeof item as "string" | "boolean";
    const key = path.join(".");
    const current = fields.get(key);
    if (!current) fields.set(key, {
      scope: context.scope, path, type, required: null, nullable: item === null, enum: [], example: item,
      desc: `PRD JSON 示例中的 ${path.join(".").replaceAll(".$item", "[]")}，业务约束待核对`,
      role: context.direction === "request" ? "submit" : "display", source: "prd", evidence: context.evidence,
      confidence: 0.65, usage: [], direction: context.direction,
    });
    else {
      current.nullable ||= item === null;
      if (current.type === "unknown" && current.example === null && item !== null) {
        current.type = type; current.example = item;
      } else if (item !== null && current.type !== type) {
        current.type = ["int", "number"].includes(current.type) && ["int", "number"].includes(type) ? "number" : "unknown";
      }
    }
    if (Array.isArray(item)) for (const child of item) walk(child, [...path, "$item"]);
    else if (item !== null && typeof item === "object") for (const [name, child] of Object.entries(item)) {
      if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) walk(child, [...path, name]);
      else context.unknowns.push(`PRD ${context.evidence.loc} 字典键“${name}”未建成静态参数，完整内容保留在 JSON 示例。`);
    }
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [name, item] of Object.entries(value)) {
      if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) walk(item, [name]);
      else context.unknowns.push(`PRD ${context.evidence.loc} 根级键“${name}”无法建成技术参数，需有依据的英文参数设计。`);
    }
  } else context.unknowns.push(`PRD ${context.evidence.loc} 根级 JSON 非对象，请求/响应模型待确认，不编造外层容器。`);
  return [...fields.values()];
}

export function parsePrd(text: string, file = "prd.md"): PrdAnalysis {
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "PRD exceeds the 2 MiB limit");
  const tree = unified().use(remarkParse).use(remarkGfm).parse(text);
  // Transcript and plain-text sources carry no headings; their regions need content-based naming.
  const unstructured = tree.children.every(node => node.type !== "heading");
  const lines = text.split(/\r?\n/);
  const result: PrdAnalysis = {
    analysisVersion: "0.1", hash: sha256(text), document: file, sections: [], fields: [], endpoints: [], needs: [], unknowns: [], frontendScenarios: [],
  };
  let heading = "PRD";
  let endpoint: RequestHint | undefined;
  let need: NonNullable<PrdAnalysis["needs"]>[number] | undefined;
  let needDepth = 0;
  let direction: Observation["direction"] = "unknown";
  const headings: { depth: number; name: string }[] = [];
  function visit(node: RootContent) {
    const start = node.position?.start.line ?? 1;
    const end = node.position?.end.line ?? start;
    const quote = lines.slice(start - 1, end).join("\n").trim();
    const evidence = { type: "prd" as const, file, loc: lineLoc(start, end), quote: quote || heading };
    if (node.type === "heading") {
      heading = toString(node);
      while (headings.length && headings.at(-1)!.depth >= node.depth) headings.pop();
      headings.push({ depth: node.depth, name: heading });
      const found = endpointIn(heading, file, evidence);
      if (found) { endpoint = found; need = undefined; result.endpoints.push(found); direction = "unknown"; }
      else {
        const operation = inferOperation(heading);
        const headingCategory = category(heading);
        const parameterHeading = headingCategory === "request" || headingCategory === "response";
        if (operation && node.depth > 1 && ["query", "action"].includes(headingCategory) && !parameterHeading) {
          need = { key: `need:${start}`, name: heading, operation, evidence,
            context: { page: headings.find(item => item.depth === 2)?.name ?? headings[0]?.name ?? heading } };
          needDepth = node.depth;
          endpoint = undefined;
          direction = "unknown";
          result.needs!.push(need);
        } else if (!parameterHeading && (node.depth <= 2 || need && node.depth <= needDepth)) {
          endpoint = undefined; need = undefined; direction = "unknown";
        }
      }
      if (category(heading) === "request") direction = "request";
      if (category(heading) === "response") direction = "response";
    } else {
      const raw = toString(node);
      const found = endpointIn(raw, file, evidence);
      if (found && !result.endpoints.some(item => item.key === found.key)) {
        endpoint = found; result.endpoints.push(found);
      }
    }
    if (endpoint && direction !== "response" && node.type !== "table" && node.type !== "heading") {
      const contentType = /\bContent-Type\s*:\s*([A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+)/i.exec(toString(node))?.[1];
      if (contentType) {
        const media = contentType.toLowerCase();
        endpoint.requestFormat = { encoding: media === "application/json" || media.endsWith("+json") ? "json"
          : media === "application/x-www-form-urlencoded" ? "urlencoded" : media === "multipart/form-data" ? "multipart"
            : media === "text/xml" ? "xml" : "unknown", contentType, evidence };
      }
    }
    const sectionText = toString(node);
    const regionHeading = unstructured ? derivedHeading(sectionText) : undefined;
    const bareLabel = Boolean(regionHeading) && sectionText.replace(/^\[IMAGE[^\]]*\]\s*/gm, "").replace(/^原文：/gm, "")
      .replace(/^不确定：.*$/gm, "").replace(/[\s　]/g, "") === regionHeading!.replace(/[\s　]/g, "");
    const sectionCategory = category(regionHeading ?? heading, unstructured ? sectionText : "");
    result.sections.push({
      id: `PRD-${String(result.sections.length + 1).padStart(3, "0")}`,
      heading: regionHeading ?? heading, category: bareLabel && sectionCategory === "unknown" ? "screen" : sectionCategory,
      text: sectionText, evidence,
      ...(endpoint ? { endpointKey: endpoint.key } : {}),
      ...(need ? { needKey: need.key } : {}),
      headingPath: headings.length ? headings.map(item => item.name) : [regionHeading ?? heading],
    });
    if (node.type === "paragraph" || node.type === "list") {
      const paragraphs: RootContent[] = [];
      function collect(content: RootContent) {
        if (content.type === "paragraph") paragraphs.push(content);
        else if ("children" in content) for (const child of content.children) collect(child as RootContent);
      }
      collect(node);
      for (const paragraph of paragraphs) {
        const description = toString(paragraph).trim();
        if (!/(?:用户|前端|页面|点击|单击|进入|打开|选择|输入|提交|展示|查看|切换|\b(?:user|screen|click|select|display|submit)\b)/i.test(description)
          || endpointIn(description, file, evidence)) continue;
        const first = paragraph.position?.start.line ?? start;
        const last = paragraph.position?.end.line ?? first;
        result.frontendScenarios!.push({
          id: `scenario:${first}`, page: headings.find(item => item.depth === 2)?.name ?? heading, description,
          evidence: { type: "prd", file, loc: lineLoc(first, last), quote: lines.slice(first - 1, last).join("\n").trim() },
        });
      }
      const raw = toString(node);
      const buttons = [...raw.matchAll(/(?:点击|单击|按下)\s*[“"「]?([^，。；：”"」\n]{1,12}?)(?:按钮|[”"」])/gu)];
      for (const button of buttons) {
        const label = button[1]!.trim(), operation = inferOperation(label);
        if (!operation) continue;
        const page = headings.find(item => item.depth === 2)?.name ?? headings[0]?.name ?? heading;
        const current = need?.operation === operation ? need : undefined;
        const action = current ?? { key: `need:${start}:button:${buttons.indexOf(button)}`, name: `${operationLabels[operation]}${page.replace(/功能$/, "")}`,
          operation, evidence, context: { page, label, control: "按钮" }, trigger: `点击${label}按钮` };
        action.context = { ...action.context, page, label, control: "按钮" };
        action.trigger = `点击${label}按钮`;
        if (!current) result.needs!.push(action);
        const section = result.sections.at(-1)!;
        if (buttons.length === 1 && !section.needKey && !section.endpointKey) section.needKey = action.key;
      }
    }
    if (node.type === "table") result.fields.push(...tableFields(node, {
      heading, scope: endpoint?.key ?? need?.key ?? heading, direction, file, lines, unknowns: result.unknowns,
    }));
    if (node.type === "code" && /^json$/i.test(node.lang ?? "")) {
      try {
        const value = z.json().parse(JSON.parse(node.value));
        const context = { scope: endpoint?.key ?? need?.key ?? heading, evidence, unknowns: result.unknowns };
        if (direction !== "unknown") result.fields.push(...jsonFields(value, { ...context, direction }));
        else if (value && typeof value === "object" && !Array.isArray(value) &&
          (Object.hasOwn(value, "request") || Object.hasOwn(value, "请求") || Object.hasOwn(value, "response") || Object.hasOwn(value, "响应"))) {
          for (const [name, item] of Object.entries(value)) {
            const side = name === "request" || name === "请求" ? "request" : name === "response" || name === "响应" ? "response" : undefined;
            if (side) result.fields.push(...jsonFields(item, { ...context, direction: side }));
            else result.unknowns.push(`PRD ${evidence.loc} 合并示例中的“${name}”未明确方向，保留原文待核对。`);
          }
        } else result.unknowns.push(`PRD ${evidence.loc} JSON 示例未明确请求或响应方向，保留原文待核对。`);
      } catch { result.unknowns.push(`PRD ${evidence.loc} JSON 代码块无法解析，需标准 JSON，不接受 HTML 实体或 Markdown 转义。`); }
    }
  }
  tree.children.forEach(visit);
  if (unstructured) result.sections = mergeRegionGroups(result.sections);
  const uiModel = extractUiModel(text, file, result.sections);
  if (uiModel.groups.length) {
    result.uiModel = uiModel;
    if (!uiModel.containers.length && !uiModel.groups.some(group => group.page)) {
      result.unknowns.push("界面控件已识别，但来源未标注页面或区域；接口的 page/container 待确认，不能按项目名或文件名猜测。");
    }
  }
  for (const generated of uiNeeds(text, file, uiModel.groups.length ? uiModel : undefined, result.sections)) {
    const covered = result.needs!.some(need => need.operation === generated.operation
      && (need.name.includes(generated.context?.container ?? "\u0000") || need.context?.container === generated.context?.container));
    if (!covered) result.needs!.push(generated);
  }
  if (result.fields.length === 0) result.unknowns.push("需求未提供可明确识别的字段表或 JSON 示例；自然语言保留为业务证据，可通过有依据的参数设计补充。");
  if (result.endpoints.length === 0) result.unknowns.push("需求未给出接口路径与请求方式，需结合界面交互与业务语义形成候选提案，待后端确认。");
  return prdAnalysisSchema.parse(result);
}

export async function readPrdSnapshot(input: PrdInput) {
  const parsed = prdInputSchema.parse(input);
  const inputs = "sources" in parsed ? parsed.sources : [parsed];
  const documents: RequirementDocument[] = [];
  const images: ImageSource[] = [];
  const names = new Set<string>();
  let total = 0;
  let imageTotal = 0;
  const addImage = async (value: string) => {
    if (images.length >= MAX_IMAGES) throw new AnalysisError("INPUT_TOO_LARGE", `At most ${MAX_IMAGES} requirement images are accepted per call`);
    const image = await readImageSource(value);
    if (images.some(item => item.ref === image.ref)) return;
    imageTotal += image.bytes;
    if (imageTotal > MAX_IMAGE_TOTAL_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "Combined requirement images exceed the 24 MiB limit");
    if (names.has(image.file.toLowerCase())) throw new AnalysisError("INVALID_INPUT", "Requirement source filenames must be unique for unambiguous evidence");
    names.add(image.file.toLowerCase());
    images.push(image);
  };
  for (const [index, source] of inputs.entries()) {
    if ("image" in source) { await addImage(source.image); continue; }
    let document: RequirementDocument;
    if ("transcript" in source) {
      const { transcript } = source;
      if (transcript.imageRef !== transcript.hash) throw new AnalysisError("INVALID_INPUT", "Transcript binding requires hash to equal imageRef");
      const fileName = transcript.fileName ?? (inputs.length === 1 ? "image-transcript.md" : `image-transcript-${index + 1}.md`);
      fileNameSchema.parse(fileName);
      document = { fileName, format: "image-transcript", hash: sha256(transcript.text), text: transcript.text,
        locations: [], warnings: [], derivedFrom: { imageRef: transcript.imageRef, hash: transcript.hash } };
    } else if ("path" in source) {
      const extension = path.extname(source.path).toLowerCase();
      if ([".png", ".jpg", ".jpeg", ".webp"].includes(extension)) { await addImage(source.path); continue; }
      const name = path.basename(source.path);
      const fileName = inputs.length > 1 || [".docx", ".xlsx"].includes(extension) || /^[A-Za-z0-9_.-]+$/.test(name) ? name : "prd.md";
      fileNameSchema.parse(fileName);
      if (extension === ".docx" || extension === ".xlsx") document = await readOfficeRequirement(source.path, fileName, extension.slice(1) as "docx" | "xlsx");
      else {
        if (/\.(?:doc|xls|xlsm|docm|pdf|zip|pptx?)$/i.test(source.path)) {
          throw new AnalysisError("UNSUPPORTED_INPUT", "Provide UTF-8 text/Markdown, DOCX/XLSX or PNG/JPEG/WebP images; legacy, macro and PDF formats require a text export");
        }
        const text = await readTextFile(source.path);
        if (text.includes("\0") || text.startsWith("PK\u0003\u0004")) throw new AnalysisError("UNSUPPORTED_INPUT", "Binary requirement input requires DOCX/XLSX or a UTF-8 text export");
        document = { fileName, format: extension === ".md" ? "markdown" : "text", hash: sha256(text), text, locations: [], warnings: [] };
      }
      document.inputPath = path.resolve(source.path);
    } else {
      const text = "text" in source ? source.text : await readPrdUrl(source.url);
      if (text.includes("\0") || text.startsWith("PK\u0003\u0004")) throw new AnalysisError("UNSUPPORTED_INPUT", "Binary requirement input requires DOCX/XLSX or a UTF-8 text export");
      const fileName = "text" in source ? source.fileName ?? (inputs.length === 1 ? "prd.md" : `requirements-${index + 1}.md`)
        : inputs.length === 1 ? "prd-url.md" : `requirements-url-${index + 1}.md`;
      document = { fileName, format: fileName.endsWith(".md") ? "markdown" : "text", hash: sha256(text), text, locations: [], warnings: [] };
    }
    if ((total += Buffer.byteLength(document.text)) > 16 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Combined requirement text exceeds the 16 MiB limit");
    if (names.has(document.fileName.toLowerCase())) throw new AnalysisError("INVALID_INPUT", "Requirement source filenames must be unique for unambiguous evidence");
    names.add(document.fileName.toLowerCase());
    documents.push(document);
  }
  if (!documents.length) throw new AnalysisError("INVALID_INPUT", "Images only supply evidence; at least one text requirement source is required");
  for (const document of documents) {
    if (document.derivedFrom && !images.some(image => image.ref === document.derivedFrom!.imageRef)) {
      throw new AnalysisError("INVALID_INPUT", "Transcript references an image that was not registered in the same call; submit the image and its transcript together");
    }
  }
  const extended = inputs.length > 1 || images.length > 0
    || documents.some(document => ["docx", "xlsx", "image-transcript"].includes(document.format));
  const hash = extended ? sha256(JSON.stringify([REQUIREMENT_PARSER_VERSION, IMAGE_PARSER_VERSION,
    documents.map(({ fileName, hash, text }) => ({ fileName, hash, text })),
    images.map(({ ref, file, format, bytes, width, height }) => ({ ref, file, format, bytes, width, height }))])) : documents[0]!.hash;
  return { documents, images, hash, extended };
}

export function analyzePrdSnapshot(snapshot: Awaited<ReturnType<typeof readPrdSnapshot>>): PrdAnalysis {
  const analyses = snapshot.documents.map(document => parsePrd(document.text, document.fileName));
  const result: PrdAnalysis = analyses.length === 1 ? analyses[0]! : {
    analysisVersion: "0.1", hash: snapshot.hash, document: "requirements.md", sections: [], fields: [], endpoints: [], needs: [], unknowns: [], frontendScenarios: [],
  };
  if (analyses.length > 1) for (const [index, analysis] of analyses.entries()) {
    const key = (value: string) => `source:${index + 1}:${value}`;
    result.sections.push(...analysis.sections.map(section => ({ ...section, id: key(section.id), ...(section.needKey ? { needKey: key(section.needKey) } : {}) })));
    result.needs!.push(...(analysis.needs ?? []).map(need => ({ ...need, key: key(need.key) })));
    result.frontendScenarios!.push(...(analysis.frontendScenarios ?? []).map(scenario => ({ ...scenario, id: key(scenario.id) })));
    result.fields.push(...analysis.fields.map(field => ({ ...field,
      scope: analysis.needs?.some(need => need.key === field.scope) ? key(field.scope) : field.scope })));
    result.endpoints.push(...analysis.endpoints);
    result.unknowns.push(...analysis.unknowns.map(message => `${analysis.document}: ${message}`));
  }
  result.hash = snapshot.hash;
  const uiModel = mergeUiModels(analyses.map(analysis => analysis.uiModel));
  if (uiModel) result.uiModel = uiModel;
  result.unknowns.push(...snapshot.documents.flatMap(document => document.warnings));
  for (const image of snapshot.images) {
    if (!snapshot.documents.some(document => document.derivedFrom?.imageRef === image.ref)) {
      result.unknowns.push(`图片 ${image.file} 已登记但未提交转写；图片证据不可用，不得据图推断字段、方法或路径`);
    }
  }
  if (snapshot.extended) result.sourceDocuments = snapshot.documents.map(document => ({
    file: document.fileName, format: document.format, hash: document.hash, text: document.text, locations: document.locations,
    ...(document.derivedFrom ? { derivedFrom: document.derivedFrom } : {}),
  }));
  if (snapshot.images.length) result.imageSources = snapshot.images.map(({ sourcePath: _sourcePath, ...image }) => {
    const transcript = snapshot.documents.find(document => document.derivedFrom?.imageRef === image.ref);
    return { ...image, ...(transcript ? { transcript: { hash: transcript.hash, text: transcript.text } } : {}) };
  });
  return prdAnalysisSchema.parse(result);
}

export async function ingestPrd(input: PrdInput) {
  return analyzePrdSnapshot(await readPrdSnapshot(input));
}
