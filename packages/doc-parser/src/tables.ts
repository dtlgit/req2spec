import { parse, type DefaultTreeAdapterMap } from "parse5";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import type { RootContent } from "mdast";
import { HTTP_METHODS, type Contract, type Field } from "@req2spec/schema";
import { AnalysisError } from "@req2spec/analysis-core";
import { object, string, validName, ParseContext, type AuditIssue, type Json, type RecordJson } from "./models.js";
import { readStructured } from "./document.js";
import { mapField } from "./schema-mapper.js";

type Block = { text: string; line: number; heading?: number; table?: { cells: string[]; line: number }[]; code?: boolean };
type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
const isElement = (node: Node): node is Element => "tagName" in node;
function nodeText(node: Node): string {
  if (node.nodeName === "#text") return (node as DefaultTreeAdapterMap["textNode"]).value;
  if (isElement(node) && ["script", "style"].includes(node.tagName)) return "";
  if (isElement(node) && node.tagName === "br") return "\n";
  return "childNodes" in node ? node.childNodes.map(nodeText).join("") : "";
}
const lineOf = (node: Node) => ("sourceCodeLocation" in node && node.sourceCodeLocation?.startLine) || 1;
export function htmlBlocks(text: string) {
  const tree = parse(text, { sourceCodeLocationInfo: true });
  const blocks: Block[] = [];
  const specs: RecordJson[] = [];
  let showdoc = false;
  let nodes = 0;
  function bound(node: Node, depth: number) {
    if (depth > 80 || ++nodes > 100_000) throw new AnalysisError("INPUT_TOO_LARGE", "HTML exceeds the structural depth/node limit");
    if ("childNodes" in node) node.childNodes.forEach(child => bound(child, depth + 1));
  }
  bound(tree, 0);
  nodes = 0;
  function walk(node: Node, depth: number) {
    if (depth > 80 || ++nodes > 100_000) throw new AnalysisError("INPUT_TOO_LARGE", "HTML exceeds the structural depth/node limit");
    if (isElement(node)) {
      showdoc ||= node.attrs.some(attr => ["id", "class", "name", "content"].includes(attr.name) && /showdoc/i.test(attr.value));
      if (node.tagName === "script") {
        const raw = node.childNodes.map(child => child.nodeName === "#text" ? (child as DefaultTreeAdapterMap["textNode"]).value : "").join("");
        if (/^\s*\{/.test(raw) && /"(?:openapi|swagger)"\s*:/.test(raw)) {
          const spec = readStructured(raw);
          if (spec) specs.push(spec);
        }
        return;
      }
      if (["style", "nav", "header", "footer"].includes(node.tagName)) return;
      if (node.tagName === "table") {
        const rows: { cells: string[]; line: number }[] = [];
        function tableWalk(child: Node) {
          if (isElement(child) && child.tagName === "tr") {
            rows.push({ cells: child.childNodes.filter(item => isElement(item) && ["td", "th"].includes(item.tagName)).map(nodeText).map(item => item.trim()), line: lineOf(child) });
          } else if ("childNodes" in child) child.childNodes.forEach(tableWalk);
        }
        tableWalk(node);
        blocks.push({ text: nodeText(node), line: lineOf(node), table: rows });
        return;
      }
      if (/^h[1-6]$/.test(node.tagName)) {
        blocks.push({ text: nodeText(node).trim(), line: lineOf(node), heading: Number(node.tagName[1]) });
        return;
      }
      if (["p", "li", "pre"].includes(node.tagName)) {
        blocks.push({ text: nodeText(node).trim(), line: lineOf(node), ...(node.tagName === "pre" ? { code: true } : {}) });
        return;
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(child => walk(child, depth + 1));
  }
  walk(tree, 0);
  return { blocks, specs, showdoc };
}

export function markdownBlocks(text: string) {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(text);
  const blocks: Block[] = [];
  const specs: RecordJson[] = [];
  function walk(node: RootContent) {
    const line = node.position?.start.line ?? 1;
    if (node.type === "heading") blocks.push({ text: toString(node), line, heading: node.depth });
    else if (node.type === "table") blocks.push({ text: toString(node), line,
      table: node.children.map(row => ({ cells: row.children.map(cell => toString(cell).trim()), line: row.position?.start.line ?? line })) });
    else if (node.type === "code") {
      if (/^\s*(?:openapi|swagger)\s*:|"(?:openapi|swagger)"\s*:/m.test(node.value)) {
        const spec = readStructured(node.value);
        if (spec) specs.push(spec);
      } else blocks.push({ text: node.value, line, code: true });
    } else if (node.type === "html") {
      const html = htmlBlocks(node.value);
      blocks.push(...html.blocks.map(block => ({ ...block, line: block.line + line - 1,
        ...(block.table ? { table: block.table.map(row => ({ ...row, line: row.line + line - 1 })) } : {}) })));
      specs.push(...html.specs);
    } else if (node.type === "list") node.children.forEach(item => item.children.forEach(child => walk(child)));
    else blocks.push({ text: toString(node), line });
  }
  tree.children.forEach(walk);
  return { blocks, specs, showdoc: false };
}

const aliases = {
  name: ["参数名", "参数名称", "字段", "字段名", "参数", "name", "field", "parameter", "parametername"],
  type: ["类型", "参数类型", "type"],
  required: ["必填", "是否必填", "必选", "是否必选", "required"],
  desc: ["说明", "描述", "备注", "参数说明", "desc", "description"],
  default: ["默认值", "default"],
  nullable: ["可空", "允许空值", "nullable"],
  enum: ["枚举", "enum"],
  location: ["位置", "参数位置", "in", "location"],
};
function columns(cells: string[]) {
  const normalized = cells.map(cell => cell.toLowerCase().replace(/\s/g, ""));
  return Object.fromEntries(Object.entries(aliases).map(([key, values]) => [key, normalized.findIndex(cell => values.includes(cell))])) as Record<keyof typeof aliases, number>;
}
const truth = (value: string): boolean | undefined => /^(true|yes|是|必填|必选|y|1)$/i.test(value) ? true
  : /^(false|no|否|可选|n|0)$/i.test(value) ? false : undefined;
function tableType(value: string): RecordJson {
  const raw = value.trim().toLowerCase();
  const array = /^(?:array|list)\s*[<[](.+)[>\]]$/.exec(raw) ?? /^(.+)\[\]$/.exec(raw);
  if (array) return { type: "array", items: tableType(array[1]!) };
  const type = /^(int|integer|long|int32|int64)$/.test(raw) ? "integer"
    : /^(float|double|decimal|number)$/.test(raw) ? "number"
      : /^(bool|boolean)$/.test(raw) ? "boolean"
        : /^(str|string|text|date|datetime|timestamp)$/.test(raw) ? "string"
          : /^(object|json)$/.test(raw) ? "object" : /^(array|list)$/.test(raw) ? "array" : "";
  return { ...(type ? { type } : {}), "x-table-type": value };
}
type Draft = { name: string; loc: string; method?: Contract["endpoints"][number]["method"]; path?: string;
  fields: { direction: "request" | "response"; path: string[]; field: Field }[]; extensions: RecordJson };

export function parseTables(contract: Contract, ctx: ParseContext, blocks: Block[], html: boolean, marker: boolean) {
  const fixed = html && (marker || blocks.some(block => {
    if (!block.table?.[0]) return false;
    const cols = columns(block.table[0].cells);
    return cols.name >= 0 && cols.type >= 0 && cols.required >= 0 && cols.desc >= 0 &&
      (cols.default >= 0 || block.table[0].cells.some(cell => /参数名|是否必填|必选/.test(cell)));
  }));
  const tier = fixed ? "L2" as const : "L3" as const;
  const quality = fixed ? "medium" as const : "low" as const;
  const drafts: Draft[] = [];
  const issueOwners = new Map<AuditIssue, Draft>();
  let draft: Draft = { name: "API", loc: "L1", fields: [], extensions: {} };
  let direction: "request" | "response" | undefined;
  let section = "";
  let location: Field["location"] | undefined;
  const push = () => { if (draft.path || draft.method || draft.fields.length) drafts.push(draft); };
  for (const block of blocks) {
    const text = block.text.trim();
    const sectionKind = /错误码|error.?codes?|状态码|state.?enum|分页|pagination|空值|null.?semantic|wrapper|包裹/i.test(text) && block.heading;
    const requestHeading = /请求参数|输入参数|request(?:\s+(?:parameters|body|headers?))?|query|path parameters|body参数/i.test(text);
    const responseHeading = /返回参数|返回字段|响应参数|响应字段|response|返回数据|返回示例|响应示例/i.test(text);
    const urlHeading = /请求\s*(?:地址|URL)|request\s+url/i.test(text);
    const methodHeading = /请求方式|请求方法|request\s+method|^method\b/i.test(text);
    const inline = block.table ? null : /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(https?:\/\/[^\s`]+|\/[^\s`|]*)/i.exec(text);
    if (block.heading && (inline || (block.heading <= 2 && !requestHeading && !responseHeading && !urlHeading && !methodHeading && !sectionKind))) {
      push();
      draft = { name: text || "API", loc: `L${block.line}`, fields: [], extensions: {} };
      direction = undefined; location = undefined; section = "";
    }
    if (block.heading) {
      section = text;
      if (requestHeading && !urlHeading && !methodHeading) direction = "request";
      if (responseHeading) direction = "response";
      location = /\bquery\b/i.test(text) ? "query" : /\bheader/i.test(text) ? "header" : /\bcookie/i.test(text) ? "cookie"
        : /\bpath\b/i.test(text) ? "path" : /\bbody\b/i.test(text) ? "body" : undefined;
    }
    if (inline) {
      const nextPath = routePath(inline[2]!);
      if (draft.path && (draft.path !== nextPath || draft.method !== inline[1]!.toUpperCase())) {
        push(); draft = { name: text, loc: `L${block.line}`, fields: [], extensions: {} }; direction = undefined;
      }
      draft.method = inline[1]!.toUpperCase() as NonNullable<Draft["method"]>; draft.path = nextPath;
    } else {
      if (methodHeading || /请求方式|请求方法|request\s+method|^method\b/i.test(section)) {
        const method = text.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/i)?.[1];
        if (method) draft.method = method.toUpperCase() as NonNullable<Draft["method"]>;
      }
      if (!block.table && (urlHeading || /请求\s*(?:地址|URL)|request\s+url/i.test(section))) {
        const route = text.match(/https?:\/\/[^\s`]+|\/[^\s`|]+/)?.[0];
        if (route) draft.path = routePath(route);
      }
    }
    if (block.code && !inline && !urlHeading && !methodHeading && direction && /^\s*[{[]/.test(text)) {
      draft.extensions[`x-${direction}-examples`] = text;
    }
    if (!block.table?.length) continue;
    const cols = columns(block.table[0]!.cells);
    if (cols.name < 0 || cols.type < 0 || sectionKind || /错误码|error.?codes?|状态码|state.?enum|分页|pagination|空值|null.?semantic|wrapper|包裹/i.test(section)) {
      const semanticsKey = /错误码|error.?codes?/i.test(section) ? "x-error-codes"
        : /状态|state/i.test(section) ? "x-state-enums" : /分页|pagination/i.test(section) ? "x-pagination"
          : /空值|null/i.test(section) ? "x-null-semantics" : /wrapper|包裹/i.test(section) ? "x-envelope" : "x-unclassified-tables";
      const previous = Array.isArray(draft.extensions[semanticsKey]) ? draft.extensions[semanticsKey] : [];
      draft.extensions[semanticsKey] = [...previous, { heading: section, loc: `L${block.line}`, rows: block.table.map(row => row.cells) }];
      continue;
    }
    if (!direction) {
      const previous = Array.isArray(draft.extensions["x-unclassified-tables"]) ? draft.extensions["x-unclassified-tables"] : [];
      draft.extensions["x-unclassified-tables"] = [...previous, { loc: `L${block.line}`, rows: block.table.map(row => row.cells) }];
      continue;
    }
    for (const row of block.table.slice(1)) {
      const cell = (key: keyof typeof aliases) => row.cells[cols[key]] ?? "";
      const rawName = cell("name");
      const parts = rawName.replace(/\[\]/g, ".$item").split(".").map(part => part.trim());
      if (!parts.length || !parts.every(part => validName(part) || part === "$item") || parts[0] === "$item") {
        const previous = Array.isArray(draft.extensions["x-unmapped-rows"]) ? draft.extensions["x-unmapped-rows"] : [];
        draft.extensions["x-unmapped-rows"] = [...previous, { loc: `L${row.line}`, cells: row.cells }];
        continue;
      }
      const rawRequired = truth(cell("required"));
      const rawNullable = truth(cell("nullable"));
      const schema: RecordJson = { ...tableType(cell("type")), description: cell("desc"), nullable: rawNullable === true };
      if (cell("enum")) {
        try { schema.enum = JSON.parse(cell("enum")) as Json; }
        catch { schema["x-enum-prose"] = cell("enum"); }
      }
      if (cell("default")) schema.default = cell("default");
      const issueStart = ctx.issues.length;
      const field = mapField(ctx, parts.at(-1)!, schema, rawRequired === true, `L${row.line}`, direction);
      ctx.issues.slice(issueStart).forEach(issue => {
        issueOwners.set(issue, draft);
        issue.loc = `L${row.line}`;
        issue.fieldPath = `${direction}.${rawName}`;
      });
      function tableProvenance(node: Field) {
        node.extensions = { ...node.extensions, "x-table-schema-path": node.evidence.loc };
        node.evidence = ctx.evidence(`L${row.line}`);
        node.parseConfidence = quality;
        node.confidence = node.type === "unknown" ? 0.4 : fixed ? 0.8 : 0.6;
        if (node.type === "object") node.children.forEach(tableProvenance);
        if (node.type === "array") tableProvenance(node.items);
        if (node.type === "union") node.variants.forEach(tableProvenance);
      }
      tableProvenance(field);
      field.extensions = { ...field.extensions, "x-table-row": row.cells, "x-required-known": rawRequired !== undefined,
        "x-nullable-known": rawNullable !== undefined };
      const rowLocation = cell("location") || location;
      if (direction === "request" && parts.length === 1 && rowLocation && ["path", "query", "body", "header", "cookie"].includes(rowLocation)) {
        field.location = rowLocation as NonNullable<Field["location"]>;
        if (field.location === "path") { field.required = true; field.nullable = false; field.enum = field.enum.filter(value => value !== null); }
      }
      draft.fields.push({ direction, path: parts, field });
    }
  }
  push();
  // Tables are parsed before endpoint identities are known; retain ownership even when multiple exports share a line.
  for (const item of drafts) {
    if (!item.path || !item.method || !/^\/[^?#\s]*$/.test(item.path)) {
      ctx.endpointId = undefined;
      ctx.issue("MISSING_ENDPOINT_IDENTITY", "Table document needs an explicit HTTP method and request path; no endpoint invented", item.loc, "error");
      contract.extensions = { ...contract.extensions, "x-unmapped-sections": [
        ...(Array.isArray(contract.extensions?.["x-unmapped-sections"]) ? contract.extensions["x-unmapped-sections"] : []),
        item as unknown as Json,
      ] };
      continue;
    }
    if (contract.endpoints.some(endpoint => endpoint.method === item.method && endpoint.path === item.path)) {
      ctx.endpointId = undefined;
      ctx.issue("DUPLICATE_ENDPOINT", "Duplicate table endpoint retained as unmerged section", item.loc, "error");
      contract.extensions = { ...contract.extensions, "x-duplicate-sections": [
        ...(Array.isArray(contract.extensions?.["x-duplicate-sections"]) ? contract.extensions["x-duplicate-sections"] : []), item as unknown as Json,
      ] };
      continue;
    }
    ctx.endpointId = `EP-${String(contract.endpoints.length + 1).padStart(3, "0")}`;
    ctx.issues.forEach(issue => { if (issueOwners.get(issue) === item) issue.endpointId = ctx.endpointId; });
    const request: Field[] = [];
    const response: Field[] = [];
    for (const entry of item.fields) {
      if (entry.field.extensions?.["x-required-known"] === false) ctx.issue("UNKNOWN_REQUIRED", "Table does not declare requiredness; false is an unconfirmed placeholder", entry.field.evidence.loc);
      if (entry.direction === "request" && !entry.field.location && entry.path.length === 1) ctx.issue("UNKNOWN_PARAMETER_LOCATION", "Table does not declare parameter location; default body namespace requires review", entry.field.evidence.loc);
      if (entry.field.extensions?.["x-nullable-known"] === false) ctx.issue("UNKNOWN_NULLABILITY", "Table does not explicitly declare nullability", entry.field.evidence.loc);
      if (entry.field.extensions?.["x-enum-prose"]) ctx.issue("UNPARSED_ENUM", "Enum is prose rather than a JSON value list; original text retained", entry.field.evidence.loc);
      insertField(entry.direction === "request" ? request : response, entry.path, entry.field, ctx, quality);
    }
    if (item.extensions["x-unmapped-rows"]) ctx.issue("UNMAPPED_TABLE_ROWS", "Some parameter names cannot be represented; raw rows retained", item.loc, "error");
    if (item.extensions["x-unclassified-tables"]) ctx.issue("UNCLASSIFIED_TABLE", "Tables with no request/response classification were retained without inventing fields", item.loc);
    if (item.extensions["x-response-examples"] && !response.length) ctx.issue("EXAMPLE_ONLY_RESPONSE", "Response has only an example; declared types/requiredness need an exported schema", item.loc);
    if (!response.length) ctx.issue("MISSING_RESPONSE_FIELDS", "No explicitly declared response fields extracted", item.loc);
    const low = ctx.issues.some(issue => issue.endpointId === ctx.endpointId &&
      (issue.severity === "error" || ["UNKNOWN_TYPE", "UNKNOWN_REQUIRED", "UNKNOWN_PARAMETER_LOCATION", "IMPLICIT_CONTAINER", "NESTING_CONFLICT"].includes(issue.code)));
    contract.endpoints.push({ id: ctx.endpointId, name: item.name, scene: "API", method: item.method, path: item.path,
      pathConfidence: 1, usage: [], evidence: [ctx.evidence(item.loc)], request: { fields: request },
      response: { fields: response, envelope: item.extensions["x-envelope"] !== undefined },
      states: [], frontendAssumptions: [], openQuestions: [], parseConfidence: low ? "low" : quality,
      extensions: { ...item.extensions, "x-parser-tier": tier } });
  }
  ctx.endpointId = undefined;
  if (!contract.endpoints.length) ctx.issue("NO_ENDPOINTS", "No complete endpoint declarations found; export raw API specification or parameter tables", "L1", "error");
  if (!fixed) ctx.issue("GENERIC_TABLE_FALLBACK", "Generic export parsing is low confidence and requires manual review", "L1");
  return { format: html ? fixed ? "showdoc-html" as const : "generic-html" as const : "markdown" as const, tier };
}

function routePath(raw: string): string {
  let path = raw;
  if (/^https?:\/\//i.test(raw)) {
    try { path = new URL(raw).pathname; } catch { return raw; }
  }
  return path.split(/[?#]/)[0] ?? path;
}
function insertField(fields: Field[], parts: string[], leaf: Field, ctx: ParseContext, quality: "medium" | "low") {
  const [head, ...tail] = parts;
  if (!head) return;
  const previous = fields.find(field => field.name === head && (tail.length || field.location === leaf.location));
  if (!tail.length) {
    if (!previous) fields.push(leaf);
    else if (previous.extensions?.["x-implicit-container"] && previous.type === leaf.type) {
      const index = fields.indexOf(previous);
      fields[index] = leaf.type === "object" && previous.type === "object" ? { ...leaf, children: previous.children }
        : leaf.type === "array" && previous.type === "array" ? { ...leaf, items: previous.items } : leaf;
    } else {
      ctx.issue("DUPLICATE_FIELD", "Duplicate or conflicting table field retained in x-duplicate-fields", leaf.evidence.loc, "error");
      previous.extensions = { ...previous.extensions, "x-duplicate-fields": [
        ...(Array.isArray(previous.extensions?.["x-duplicate-fields"]) ? previous.extensions["x-duplicate-fields"] : []),
        leaf as unknown as Json,
      ] };
    }
    return;
  }
  let container = previous;
  if (!container) {
    ctx.issue("IMPLICIT_CONTAINER", "Nested field path declares a container without its own schema", leaf.evidence.loc);
    const common = Object.fromEntries(Object.entries(leaf).filter(([key]) => !["type", "children", "items", "variants"].includes(key))) as Omit<Field, "type">;
    const base = { ...common, name: head, required: false, nullable: false, enum: [], desc: "", parseConfidence: "low" as const,
      extensions: { "x-implicit-container": true }, confidence: 0.5 };
    delete base.location;
    container = tail[0] === "$item" ? { ...base, type: "array",
      items: { ...base, name: "$item", type: "object", children: [] } } : { ...base, type: "object", children: [] };
    fields.push(container);
  }
  const nestedLeaf = { ...leaf };
  delete nestedLeaf.location;
  if (container.type === "object") insertField(container.children, tail, nestedLeaf, ctx, quality);
  else if (container.type === "array" && tail[0] === "$item") {
    if (tail.length === 1) container.items = { ...nestedLeaf, name: "$item" };
    else {
      if (container.items.type === "unknown") container.items = { ...container.items, type: "object", children: [] };
      if (container.items.type === "object") insertField(container.items.children, tail.slice(1), nestedLeaf, ctx, quality);
      else ctx.issue("NESTING_CONFLICT", "Nested path conflicts with array item type", leaf.evidence.loc, "error");
    }
  } else {
    ctx.issue("NESTING_CONFLICT", "Nested path conflicts with declared container type", leaf.evidence.loc, "error");
    container.extensions = { ...container.extensions, "x-conflicting-nested-field": leaf as unknown as Json };
  }
}
