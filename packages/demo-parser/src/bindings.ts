import { parse, NodeTypes, type RootNode, type TemplateChildNode } from "@vue/compiler-dom";
import { parse as parseHtml, type DefaultTreeAdapterMap } from "parse5";
import type { Interaction, Observation } from "@req2spec/analysis-core";
import { inferOperation, lineLoc } from "@req2spec/analysis-core";
import { expressionPaths } from "./script.js";

export interface Binding {
  root: string;
  path: string[];
  role: Observation["role"];
  line: number;
  snippet: string;
  declaredType?: Observation["type"];
  required?: boolean;
  enum?: Observation["enum"];
  context?: Observation["context"];
  direction?: Observation["direction"];
}

export function vueBindings(template: string, startLine: number, unknowns: string[], file: string, interactions: Interaction[] = []): Binding[] {
  let tree: RootNode;
  try { tree = parse(template); }
  catch {
    unknowns.push(`${file} 模板语法错误，无法完整分析绑定。`);
    return [];
  }
  const result: Binding[] = [];
  const labels = new Map<string, string>();
  function staticText(node: TemplateChildNode): string {
    if (node.type === NodeTypes.TEXT) return node.content.trim();
    return node.type === NodeTypes.ELEMENT ? node.children.map(staticText).filter(Boolean).join(" ") : "";
  }
  function attribute(node: Extract<TemplateChildNode, { type: NodeTypes.ELEMENT }>, name: string) {
    const prop = node.props.find(prop => prop.type === NodeTypes.ATTRIBUTE && prop.name === name);
    return prop?.type === NodeTypes.ATTRIBUTE ? prop.value?.content : undefined;
  }
  function collectLabels(node: TemplateChildNode) {
    if (node.type !== NodeTypes.ELEMENT) return;
    const target = attribute(node, "for");
    if (node.tag === "label" && target && staticText(node)) labels.set(target, staticText(node));
    node.children.forEach(collectLabels);
  }
  tree.children.forEach(collectLabels);
  function emit(expression: string, line: number, role: Binding["role"], snippet: string, aliases: Map<string, { root: string; path: string[] }>, extra: Partial<Binding> = {}) {
    for (const value of expressionPaths(expression)) {
      const alias = aliases.get(value.root);
      result.push({ ...value, ...(alias ? { root: alias.root, path: [...alias.path, ...value.path] } : {}),
        line, role, snippet, ...extra });
    }
    if (/\[[A-Za-z_$]/.test(expression)) unknowns.push(`${file}:${line} 动态索引绑定需要人工确认字段名。`);
  }
  function walk(node: TemplateChildNode, inherited: Map<string, { root: string; path: string[] }>, inheritedContext: NonNullable<Binding["context"]>) {
    const line = startLine + node.loc.start.line - 1;
    if (node.type === NodeTypes.INTERPOLATION) {
      if (node.content.type === NodeTypes.SIMPLE_EXPRESSION) emit(node.content.content, line, "display", node.loc.source, inherited,
        { context: { ...inheritedContext, ...(inheritedContext.control === "选择框" ? { operation: "read" as const } : {}) } });
      return;
    }
    if (node.type !== NodeTypes.ELEMENT) return;
    const context = { ...inheritedContext };
    const label = attribute(node, "aria-label") ?? attribute(node, "label") ?? labels.get(attribute(node, "id") ?? "")
      ?? (node.tag === "label" ? staticText(node) : undefined) ?? attribute(node, "placeholder");
    if (label) context.label = label;
    const heading = node.children.find(child => child.type === NodeTypes.ELEMENT && /^h[1-6]$/.test(child.tag));
    if (["section", "main", "article", "form", "el-form"].includes(node.tag)) {
      const container = attribute(node, "aria-label") ?? (heading ? staticText(heading) : undefined);
      if (container) {
        context.container = container;
        context.containerControl = ["form", "el-form"].includes(node.tag) ? "表单" : "区域";
      }
      if (container && !context.page && node.tag !== "form" && node.tag !== "el-form") context.page = container;
      const operation = container && inferOperation(container);
      if (operation) context.operation = operation;
      context.boundary = `${file}:${line}`;
    }
    if (/^(?:select|el-select|a-select)$/.test(node.tag)) context.control = "选择框";
    else if (/^(?:input|textarea|el-input|a-input)$/.test(node.tag)) context.control = "输入框";
    else if (/^(?:table|ul|ol|el-table|a-table)$/.test(node.tag)) context.control = "列表";
    const submit = node.props.find(prop => prop.type === NodeTypes.DIRECTIVE && prop.name === "on"
      && prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.content === "submit");
    if (submit?.type === NodeTypes.DIRECTIVE && submit.exp?.type === NodeTypes.SIMPLE_EXPRESSION) {
      const operation = inferOperation(submit.exp.content);
      if (operation) context.operation = operation;
    }
    const aliases = new Map(inherited);
    const loop = node.props.find(prop => prop.type === NodeTypes.DIRECTIVE && prop.name === "for");
    if (loop?.type === NodeTypes.DIRECTIVE && loop.exp?.type === NodeTypes.SIMPLE_EXPRESSION) {
      const match = /^(?:\(\s*([A-Za-z_$]\w*)[^)]*\)|([A-Za-z_$]\w*))\s+(?:in|of)\s+(.+)$/.exec(loop.exp.content.trim());
      if (match) {
        const paths = expressionPaths(match[3]!);
        const source = paths[0];
        if (source) {
          const parent = aliases.get(source.root);
          const normalized = parent ? { root: parent.root, path: [...parent.path, ...source.path] } : source;
          aliases.set(match[1] ?? match[2]!, { root: normalized.root, path: [...normalized.path, "$item"] });
          emit(match[3]!, startLine + loop.loc.start.line - 1, context.control === "选择框" ? "filter" : "display", loop.loc.source, inherited,
            { context: { ...context, ...(context.control === "选择框" ? { operation: "read" as const } : {}) } });
        }
      } else unknowns.push(`${file}:${line} v-for 结构无法归一，需要人工确认。`);
    }
    const inputType = node.props.find(prop => prop.type === NodeTypes.ATTRIBUTE && prop.name === "type");
    const hasRequired = node.props.some(prop => prop.type === NodeTypes.ATTRIBUTE && prop.name === "required");
    const optionValues: string[] = [];
    function collectOptions(child: TemplateChildNode) {
      if (child.type !== NodeTypes.ELEMENT) return;
      if (child.tag === "option") {
        const value = child.props.find(prop => prop.type === NodeTypes.ATTRIBUTE && prop.name === "value");
        if (value?.type === NodeTypes.ATTRIBUTE && value.value) optionValues.push(value.value.content);
      }
      child.children.forEach(collectOptions);
    }
    if (node.tag === "select") node.children.forEach(collectOptions);
    const events = node.props.filter(prop => prop.type === NodeTypes.DIRECTIVE && prop.name === "on");
    function interaction(event: string, handler: string) {
      const actionLabel = label ?? (staticText(node) || handler || "未命名按钮");
      const operation = inferOperation(actionLabel) ?? inferOperation(handler);
      interactions.push({ id: `interaction:${file}:${line}:${node.loc.start.column}:${event}`, file, screen: context.page ?? file,
        label: actionLabel, handler, event, disposition: "pending", reason: "事件/控件已识别，需核对接口归属或纯前端效果",
        ...(operation ? { operation } : {}),
        evidence: { type: "demo", file, loc: lineLoc(line, startLine + node.loc.end.line - 1), snippet: node.loc.source } });
    }
    for (const prop of events) {
      if (prop.type !== NodeTypes.DIRECTIVE) continue;
      const event = prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION ? `${prop.arg.isStatic ? "" : "dynamic:"}${prop.arg.content}` : "dynamic-handlers";
      interaction(event, prop.exp?.type === NodeTypes.SIMPLE_EXPRESSION ? prop.exp.content : "");
    }
    if (/^(?:button|el-button|a-button)$/.test(node.tag) && !events.length) interaction("button", "");
    for (const prop of node.props) {
      if (prop.type !== NodeTypes.DIRECTIVE || prop.exp?.type !== NodeTypes.SIMPLE_EXPRESSION || prop.name === "for") continue;
      if (prop.name === "on" && prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.content === "click"
        && inferOperation(prop.exp.content)) unknowns.push(`${file}:${line} 操作按钮 ${prop.exp.content} 的接口参数边界需人工确认。`);
      if (["model", "bind", "if", "else-if", "show"].includes(prop.name)) {
        const role = prop.name === "model" ? context.operation === "read" ? "filter" : "submit"
          : ["if", "else-if", "show"].includes(prop.name) ? "state" : context.control === "选择框" ? "filter" : "display";
        emit(prop.exp.content, startLine + prop.loc.start.line - 1, role, prop.loc.source, aliases,
          { context: { ...context, ...(prop.name !== "model" && context.control === "选择框" ? { operation: "read" as const } : {}) },
          ...(prop.name === "model" ? {
            direction: "request" as const,
            ...(hasRequired ? { required: true } : {}),
            ...(["input", "select", "textarea"].includes(node.tag) ? {
              declaredType: inputType?.type === NodeTypes.ATTRIBUTE && inputType.value?.content === "checkbox" ? "boolean"
                : prop.modifiers.some(modifier => modifier.content === "number") || inputType?.type === NodeTypes.ATTRIBUTE && inputType.value?.content === "number" ? "number" : "string",
            } : {}),
            ...(optionValues.length ? { enum: [...new Set(optionValues)] } : {}),
          } : {}) });
      }
    }
    for (const child of node.children) walk(child, aliases, context);
  }
  for (const child of tree.children) walk(child, new Map(), {});
  return result;
}

type HtmlNode = DefaultTreeAdapterMap["node"];
export function htmlBindings(text: string): { bindings: Binding[]; scripts: { content: string; line: number }[]; forms: { action: string; method: string; enctype: string; line: number; scope: string }[]; interactions: Interaction[] } {
  const document = parseHtml(text, { sourceCodeLocationInfo: true });
  const result: ReturnType<typeof htmlBindings> = { bindings: [], scripts: [], forms: [], interactions: [] };
  function walk(node: HtmlNode, inheritedScope = "html_form", inheritedContext: NonNullable<Binding["context"]> = {}) {
    let scope = inheritedScope;
    const context = { ...inheritedContext };
    if ("tagName" in node) {
      const attributes = new Map(node.attrs.map(attr => [attr.name, attr.value]));
      const loc = node.sourceCodeLocation;
      const line = loc?.startLine ?? 1;
      if (node.tagName === "form") {
        scope = `html_form_${line}`;
        context.boundary = scope;
        const operation = inferOperation(attributes.get("action") ?? "");
        if (operation) context.operation = operation;
      }
      const label = attributes.get("aria-label") ?? attributes.get("placeholder");
      const events = [...attributes.keys()].filter(name => /^on[a-z]+$/.test(name)).map(name => name.slice(2));
      if (node.tagName === "button" && !events.length) events.push("button");
      for (const event of events) {
        const handler = attributes.get(`on${event}`) ?? "";
        const content = "childNodes" in node ? node.childNodes.filter(child => "value" in child).map(child => "value" in child ? child.value : "").join("").trim() : "";
        const actionLabel = label ?? (content || handler || "未命名按钮");
        const operation = inferOperation(actionLabel) ?? inferOperation(handler);
        result.interactions.push({ id: `interaction:${line}:${loc?.startCol ?? 1}:${event}`, file: "demo.html", screen: context.page ?? "demo.html",
          label: actionLabel, handler, event, disposition: "pending", reason: "控件已识别，需核对接口归属或纯前端效果",
          ...(operation ? { operation } : {}), evidence: { type: "demo", file: "demo.html", loc: lineLoc(line, loc?.endLine ?? line), snippet: text.slice(loc?.startOffset ?? 0, loc?.endOffset ?? 0) || actionLabel } });
      }
      if (label) context.label = label;
      if (node.tagName === "form" && label) { context.container = label; context.containerControl = "表单"; }
      if (node.tagName === "section" && label) {
        context.container = label; context.containerControl = "区域"; context.page ??= label; context.boundary = `section_${line}`;
      }
      if (["input", "select", "textarea"].includes(node.tagName) && attributes.has("name")) {
        const name = attributes.get("name")!;
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          const values: string[] = [];
          if (node.tagName === "select") {
            function options(item: HtmlNode) {
              if ("tagName" in item && item.tagName === "option") {
                const explicit = item.attrs.find(attr => attr.name === "value")?.value;
                const content = "childNodes" in item ? item.childNodes.filter(child => "value" in child).map(child => "value" in child ? child.value : "").join("") : "";
                values.push(explicit ?? content);
              }
              if ("childNodes" in item) item.childNodes.forEach(options);
            }
            options(node);
          }
          result.bindings.push({
            root: scope, path: [name], role: context.operation === "read" ? "filter" : "submit", line,
            direction: "request",
            context: { ...context, control: node.tagName === "select" ? "选择框" : "输入框" },
            snippet: text.split(/\r?\n/)[line - 1]?.trim() ?? `name="${name}"`,
            declaredType: attributes.get("type") === "file" ? "unknown" : attributes.get("type") === "number" ? "number"
              : attributes.get("type") === "checkbox" ? "boolean" : "string",
            required: attributes.has("required"), enum: [...new Set(values)],
          });
        }
      }
      if (node.tagName === "form" && attributes.has("action")) {
        result.forms.push({ action: attributes.get("action")!, method: (attributes.get("method") ?? "GET").toUpperCase(),
          enctype: (attributes.get("enctype") ?? "application/x-www-form-urlencoded").trim().toLowerCase(), line, scope });
      }
      if (node.tagName === "script" && !attributes.has("src") && "childNodes" in node) {
        const child = node.childNodes.find(item => item.nodeName === "#text");
        if (child && "value" in child) result.scripts.push({ content: child.value, line: child.sourceCodeLocation?.startLine ?? line });
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(child => walk(child, scope, context));
  }
  walk(document);
  return result;
}

export const bindingEvidence = (binding: Binding, file: string): Observation["evidence"] => ({
  type: "demo", file, loc: lineLoc(binding.line), snippet: binding.snippet,
});
