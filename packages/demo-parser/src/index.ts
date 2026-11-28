import path from "node:path";
import { parse } from "@vue/compiler-sfc";
import { Node, Project, SyntaxKind, ts } from "ts-morph";
import { z } from "zod";
import {
  demoAnalysisSchema, lineLoc, readDemoFiles, unique,
  type DemoAnalysis, type Observation,
} from "@req2spec/analysis-core";
import { analyzeScript, expressionPaths, type ScriptAnalysis, type ScriptContext, type Shape } from "./script.js";
import { bindingEvidence, htmlBindings, vueBindings, type Binding } from "./bindings.js";
import { traceInteraction } from "./callgraph.js";

export const demoInputSchema = z.strictObject({ path: z.string().min(1) });
export type DemoInput = z.infer<typeof demoInputSchema>;
// Bump when static extraction changes, so cached analyses cannot be reused with new code.
export const DEMO_PARSER_VERSION = "demo-1";

function screenName(file: string) {
  return file.replace(/\.[^.]+$/, "").replace(/^src\/(?:views|pages|components)\//, "");
}

export async function ingestDemo(input: DemoInput): Promise<DemoAnalysis> {
  return analyzeDemoSnapshot(await readDemoFiles(demoInputSchema.parse(input).path));
}

// The pipeline hashes and analyzes one immutable snapshot, avoiding cache-key races.
export async function analyzeDemoSnapshot({ files, hash, inventory = [] }: Pick<Awaited<ReturnType<typeof readDemoFiles>>, "files" | "hash"> & Partial<Pick<Awaited<ReturnType<typeof readDemoFiles>>, "inventory">>): Promise<DemoAnalysis> {
  const result: DemoAnalysis = {
    analysisVersion: "0.1", hash, frameworks: [], files: [...files.keys()].sort(),
    components: [], routes: [], fields: [], requests: [], interactions: [], inventory: [...inventory], unknowns: [],
    sourceRecords: [...files].filter(([, text]) => text.trim()).map(([file, text]) => {
      const lines = text.split(/\r?\n/);
      const start = lines.findIndex(line => line.trim());
      let end = lines.length - 1;
      while (!lines[end]!.trim()) end--;
      // Evidence trims outer whitespace; keep its range aligned with the retained lines.
      return { type: "demo", file, loc: lineLoc(start + 1, end + 1), snippet: text.trim() };
    }),
  };
  const project = new Project({ useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true,
    compilerOptions: { strict: true, allowJs: true, resolveJsonModule: true, esModuleInterop: true,
      module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      baseUrl: "/", paths: { "@/*": ["src/*"] } } });
  const sourceFiles: ScriptContext["sourceFiles"] = new Map();
  const components = new Map<string, { bindings: Binding[]; sources: string[]; forms: ReturnType<typeof htmlBindings>["forms"] }>();
  let vueVersion: string | undefined;
  let hasReact = false;
  function addSource(virtual: string, source: string, file: string, original: string) {
    const created = project.createSourceFile(`/${virtual}`, source, { overwrite: true });
    sourceFiles.set(created.getFilePath(), { file, text: original });
    return created.getFilePath();
  }
  for (const [file, text] of files) {
    if (path.basename(file) === "package.json") {
      try {
        const json = JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
        const deps = { ...json.dependencies, ...json.devDependencies };
        vueVersion = deps.vue ?? vueVersion;
        hasReact ||= Boolean(deps.react);
      } catch { result.unknowns.push(`${file} 不是合法 package.json，框架版本需确认。`); }
    } else if (/\.json$/i.test(file)) {
      try {
        JSON.parse(text);
        addSource(`${file}.ts`, `export default ${text}`, file, text);
      } catch { result.unknowns.push(`${file} JSON mock 无法解析。`); }
    }
    if (/\.(?:[cm]?[jt]s)$/i.test(file)) addSource(file, text, file, text);
    if (/\.vue$/i.test(file)) {
      const parsed = parse(text, { filename: file });
      if (parsed.errors.length) result.unknowns.push(`${file} SFC 存在语法错误，请修复后重新分析。`);
      const { descriptor } = parsed;
      const lines = text.split(/\r?\n/).map(() => "");
      let hasScript = false;
      for (const block of [descriptor.script, descriptor.scriptSetup]) {
        if (!block) continue;
        if (block.src || (block.lang && !["ts", "js"].includes(block.lang))) {
          result.unknowns.push(`${file} 外部脚本/非 JS/TS 脚本需人工确认。`);
          continue;
        }
        hasScript = true;
        // Preserve original SFC line numbers in the virtual TypeScript file.
        block.content.split(/\r?\n/).forEach((line, index) => { lines[block.loc.start.line - 1 + index] = line; });
      }
      const sources = hasScript ? [addSource(`${file}.ts`, lines.join("\n"), file, text)] : [];
      const supportedTemplate = descriptor.template && !descriptor.template.src && !descriptor.template.lang;
      const bindings = supportedTemplate
        ? vueBindings(descriptor.template!.content, descriptor.template!.loc.start.line, result.unknowns, file, result.interactions) : [];
      if (descriptor.template?.src || descriptor.template?.lang) result.unknowns.push(`${file} 外部/预处理模板不在首期支持范围。`);
      components.set(file, { bindings, sources, forms: [] });
    } else if (/\.html?$/i.test(file)) {
      const html = htmlBindings(text);
      result.interactions!.push(...html.interactions.map(item => ({ ...item, id: `${file}:${item.id}`,
        file, evidence: { ...item.evidence, file } })));
      const sources = html.scripts.map((script, index) => addSource(`${file}.${index}.ts`,
        "\n".repeat(script.line - 1) + script.content, file, text));
      components.set(file, { bindings: html.bindings, sources, forms: html.forms });
    } else if (/\.[jt]sx$/i.test(file)) {
      hasReact = true;
      result.unknowns.push(`${file} JSX/TSX 页面绑定未实现，React 支持属于二期。`);
    }
  }
  const vueFiles = [...components.keys()].filter(file => file.endsWith(".vue"));
  const htmlFiles = [...components.keys()].filter(file => /\.html?$/.test(file));
  if (vueFiles.length) result.frameworks.push({ name: "vue3", supported: !vueVersion || /(?:^|[~^>=\s])3[.x]/.test(vueVersion),
    evidence: [...vueFiles, ...(vueVersion ? [`package.json vue=${vueVersion}`] : [])] });
  if (htmlFiles.length) result.frameworks.push({ name: "html", supported: true, evidence: htmlFiles });
  if (hasReact) result.frameworks.push({ name: "react", supported: false, evidence: result.files.filter(file => /\.[jt]sx$|package\.json$/.test(file)) });
  if (!components.size) result.frameworks.push({ name: "unknown", supported: false, evidence: [] });
  if (!components.size) result.unknowns.push("未找到 Vue3/静态 HTML 页面，不能仅凭独立类型或 mock 认定前端使用字段。");
  const scriptResults = new Map<string, ScriptAnalysis>();
  for (const source of project.getSourceFiles()) {
    const info = sourceFiles.get(source.getFilePath())!;
    if (project.getProgram().compilerObject.getSyntacticDiagnostics(source.compilerNode).length) {
      result.unknowns.push(`${info.file} JS/TS 语法错误，跳过类型/mock/请求提取，绑定保留待确认。`);
      scriptResults.set(source.getFilePath(), { shapes: new Map(), refs: new Set(), imports: [], requests: [] });
      continue;
    }
    const context: ScriptContext = { project, source, file: info.file, screen: screenName(info.file), sourceFiles, unknowns: result.unknowns };
    const analysis = analyzeScript(context);
    scriptResults.set(source.getFilePath(), analysis);
    result.requests.push(...analysis.requests);
    for (const object of source.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
      const route = object.getProperty("path")?.asKind(SyntaxKind.PropertyAssignment)?.getInitializer();
      const component = object.getProperty("component")?.asKind(SyntaxKind.PropertyAssignment)?.getInitializer();
      if (!route || !Node.isStringLiteral(route) || !component) continue;
      let target: string | undefined;
      if (Node.isIdentifier(component)) {
        target = source.getImportDeclarations().find(item => item.getDefaultImport()?.getText() === component.getText())?.getModuleSpecifierValue();
      } else {
        const dynamic = component.getDescendantsOfKind(SyntaxKind.CallExpression).find(call => call.getExpression().getText() === "import");
        const arg = dynamic?.getArguments()[0];
        if (arg && Node.isStringLiteral(arg)) target = arg.getLiteralText();
      }
      if (target) result.routes.push({ path: route.getLiteralText(),
        component: target.startsWith("@/") ? `src/${target.slice(2)}` : path.posix.normalize(path.posix.join(path.posix.dirname(info.file), target)),
        evidence: { type: "demo", file: info.file, loc: lineLoc(object.getStartLineNumber()),
          snippet: info.text.split(/\r?\n/)[object.getStartLineNumber() - 1]?.trim() || object.getText().split("\n")[0]! } });
      else result.unknowns.push(`${info.file}:${object.getStartLineNumber()} 路由组件为动态表达式，页面归属需确认。`);
    }
  }
  for (const [file, component] of components) {
    if (file.endsWith(".vue") && result.frameworks.some(item => item.name === "vue3" && !item.supported)) {
      result.unknowns.push(`${file} Vue 版本不是 3，跳过模板字段分析。`);
      continue;
    }
    const screen = result.routes.find(route => route.component === file)?.path ?? screenName(file);
    const analysis: ScriptAnalysis = { shapes: new Map(), refs: new Set(), imports: [], requests: [] };
    for (const virtual of component.sources) {
      const child = scriptResults.get(virtual)!;
      for (const [key, shape] of child.shapes) analysis.shapes.set(key, shape);
      for (const key of child.refs) analysis.refs.add(key);
      analysis.imports.push(...child.imports);
      analysis.requests.push(...child.requests);
      if (/\.html?$/.test(file)) {
        const source = project.getSourceFileOrThrow(virtual);
        for (const binary of source.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
          if (binary.getOperatorToken().getKind() !== SyntaxKind.EqualsToken || !/\.(?:textContent|innerText|innerHTML)$/.test(binary.getLeft().getText())) continue;
          for (const value of expressionPaths(binary.getRight().getText())) component.bindings.push({
            ...value, line: binary.getStartLineNumber(), snippet: binary.getText(), role: "display",
          });
        }
      }
    }
    result.components.push({ file, screen, imports: unique(analysis.imports.filter(item => item.endsWith(".vue") || item.endsWith(".html"))) });
    for (const interaction of result.interactions!.filter(item => item.file === file)) {
      interaction.screen = screen;
      traceInteraction(interaction, component.sources.map(virtual => project.getSourceFileOrThrow(virtual)), sourceFiles, result.requests);
      // Only simple, statically visible UI assignments justify a frontend-only exclusion.
      if (!/^(?:close|open|toggle|reset)(?:Dialog|Modal|Panel|Tab|Form)\b/i.test(interaction.handler)) continue;
      const name = /^([A-Za-z_$]\w*)/.exec(interaction.handler)?.[1];
      if (!name || !new RegExp(`^${name}(?:\\(\\s*\\))?$`).test(interaction.handler.trim())) continue;
      const source = component.sources.map(virtual => project.getSourceFileOrThrow(virtual));
      if (source.some(file => file.getDescendantsOfKind(SyntaxKind.CallExpression)
        .some(call => /^(?:watch|watchEffect)$/.test(call.getExpression().getText())))) continue;
      const declaration = source.flatMap(file => [file.getFunction(name ?? ""), file.getVariableDeclaration(name ?? "")]).find(Boolean);
      const body = declaration && (Node.isFunctionDeclaration(declaration) ? declaration.getBody()
        : declaration.getInitializerIfKind(SyntaxKind.ArrowFunction)?.getBody());
      if (!body || body.getDescendantsOfKind(SyntaxKind.CallExpression).length ||
        body.getDescendantsOfKind(SyntaxKind.NewExpression).length || body.getDescendantsOfKind(SyntaxKind.AwaitExpression).length) continue;
      const statements = Node.isBlock(body) ? body.getStatements() : [];
      if (!statements.length || !statements.every(statement => Node.isExpressionStatement(statement) &&
        Node.isBinaryExpression(statement.getExpression()) &&
        statement.getExpression().asKindOrThrow(SyntaxKind.BinaryExpression).getOperatorToken().getKind() === SyntaxKind.EqualsToken)) continue;
      const assignments = statements.map(statement => statement.asKindOrThrow(SyntaxKind.ExpressionStatement)
        .getExpression().asKindOrThrow(SyntaxKind.BinaryExpression));
      if (!assignments.every(assignment => {
        const left = assignment.getLeft();
        const identifier = Node.isIdentifier(left) ? left : Node.isPropertyAccessExpression(left) && left.getName() === "value"
          && Node.isIdentifier(left.getExpression()) ? left.getExpression() : undefined;
        if (!identifier || !Node.isIdentifier(identifier)) return false;
        const variable = source.map(file => file.getVariableDeclaration(identifier.getText())).find(Boolean);
        const initializer = variable?.getInitializer();
        if (![SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword].includes(assignment.getRight().getKind())) return false;
        if (!initializer) return false;
        if (Node.isIdentifier(left)) return [SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword].includes(initializer.getKind());
        const importedRef = source.some(file => file.getImportDeclarations().some(item => item.getModuleSpecifierValue() === "vue" &&
          item.getNamedImports().some(specifier => specifier.getName() === "ref" && !specifier.getAliasNode())));
        return importedRef && Node.isCallExpression(initializer) && initializer.getExpression().getText() === "ref" &&
          [SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword].includes(initializer.getArguments()[0]?.getKind() ?? SyntaxKind.Unknown);
      })) continue;
      interaction.disposition = "frontend-only";
      interaction.reason = "本地 UI 函数仅见布尔状态赋值，无其他调用；未执行验证联动副作用";
    }
    for (const form of component.forms) {
      if (!/^\/[^?#\s]*$/.test(form.action) || !["GET", "POST"].includes(form.method)) {
        result.unknowns.push(`${file}:${form.line} HTML 表单 action/method 需确认。`);
        continue;
      }
      result.requests.push({ key: `${form.method} ${form.action}`, name: `HTML form ${form.action}`,
        method: form.method as "GET" | "POST", path: form.action, file, screen, inputScopes: [form.scope], responseScopes: [],
        requestFormat: { encoding: form.method === "GET" ? "none" : form.enctype === "multipart/form-data" ? "multipart"
          : form.enctype === "text/plain" ? "unknown" : "urlencoded",
          ...(form.method === "POST" ? { contentType: form.enctype === "multipart/form-data" ? form.enctype
            : form.enctype === "text/plain" ? "text/plain" : "application/x-www-form-urlencoded" } : {}),
          evidence: { type: "demo", file, loc: lineLoc(form.line), snippet: files.get(file)!.split(/\r?\n/)[form.line - 1]!.trim() } },
        evidence: { type: "demo", file, loc: lineLoc(form.line), snippet: files.get(file)!.split(/\r?\n/)[form.line - 1]!.trim() } });
    }
    const fields = new Map<string, Observation>();
    function emit(scope: string, fieldPath: string[], shape: Shape | undefined, binding: Binding, direction: Observation["direction"], location?: Observation["location"]) {
      if (!fieldPath.length) return;
      const key = `${scope}:${fieldPath.join(".")}:${direction}:${binding.role}:${location ?? ""}:${binding.context?.boundary ?? ""}:${binding.context?.operation ?? ""}`;
      const usage = { screen, component: file, loc: lineLoc(binding.line), role: binding.role };
      const current = fields.get(key);
      if (current) {
        if (!current.usage.some(item => JSON.stringify(item) === JSON.stringify(usage))) current.usage.push(usage);
        return;
      }
      fields.set(key, {
        scope, path: [...fieldPath], type: shape?.type ?? binding.declaredType ?? "unknown",
        required: shape?.required ?? binding.required ?? null, nullable: shape?.nullable ?? false,
        enum: shape?.enum.length ? shape.enum : binding.enum ?? [],
        ...(shape?.example === undefined ? {} : { example: shape.example }),
        desc: "", role: binding.role, source: shape?.source ?? "demo-binding",
        evidence: shape?.evidence ?? bindingEvidence(binding, file),
        confidence: shape?.confidence ?? (binding.declaredType ? 0.75 : 0.55), usage: [usage], direction,
        ...(location ? { location } : {}),
        ...(binding.context ? { context: binding.context } : {}),
      });
    }
    function walkShape(scope: string, fieldPath: string[], shape: Shape, binding: Binding, direction: Observation["direction"], location?: Observation["location"]) {
      emit(scope, fieldPath, shape, binding, direction, location);
      for (const [name, child] of shape.children) walkShape(scope, [...fieldPath, name], child, binding, direction);
      if (shape.items) walkShape(scope, [...fieldPath, "$item"], shape.items, binding, direction);
    }
    for (const binding of component.bindings) {
      if (["submit", "filter"].includes(binding.role) && binding.direction === "request"
        && (!binding.context?.operation || binding.context.operation === "read")
        && /^(?:page|pageSize|page_size|pageNo|page_no|currentPage|current_page)$/.test(binding.path.at(-1) ?? binding.root)) {
        binding.role = "pagination";
        binding.context = { ...binding.context, operation: "read" };
      }
      const root = analysis.shapes.get(binding.root);
      const parts = [...binding.path];
      if (analysis.refs.has(binding.root) && parts[0] === "value") parts.shift();
      if (!root && !parts.length && binding.root !== "html_form") {
        result.unknowns.push(`${file}:${binding.line} 绑定 ${binding.root} 无法解析来源，未自动生成字段。`);
        continue;
      }
      const prefix = root?.type === "array" || root?.type !== "object" && !parts.length ? [binding.root] : [];
      let shape = root;
      if (!parts.length && root?.type === "object") {
        result.unknowns.push(`${file}:${binding.line} 整体对象 ${binding.root} 的展示字段未明确，需确认。`);
        continue;
      }
      const fieldPath = [...prefix];
      const direction = binding.direction ?? (["submit", "pagination"].includes(binding.role) ? "request" : "unknown");
      if (prefix.length && shape) emit(binding.root, fieldPath, shape, binding, direction);
      for (const part of parts) {
        if (part === "length" && (shape?.type === "array" || shape?.type === "string")) {
          if (fieldPath.length) emit(binding.root, [...fieldPath], shape, binding, "unknown");
          break;
        }
        shape = part === "$item" ? shape?.items : shape?.children.get(part);
        fieldPath.push(part);
        emit(binding.root, [...fieldPath], shape, binding, direction);
      }
      if (!parts.length && root && prefix.length) emit(binding.root, prefix, root, binding, direction);
    }
    for (const request of analysis.requests) {
      request.screen = screen;
      for (const scope of request.inputScopes) {
        const shape = analysis.shapes.get(scope);
        if (!shape) continue;
        const binding: Binding = { root: scope, path: [], role: request.method === "GET" ? "filter" : "submit",
          line: Number(/^L(\d+)/.exec(request.evidence.loc)?.[1] ?? 1), snippet: request.evidence.type === "demo" ? request.evidence.snippet ?? request.key : request.key };
        const location = request.inputBindings?.find(value => value.scope === scope && !value.path.length)?.location
          ?? (request.method === "GET" ? "query" : "body");
        if (shape.type === "object") for (const [name, child] of shape.children) walkShape(scope, [name], child, binding, "request", location);
        else result.unknowns.push(`${file}:${binding.line} 非对象请求体需明确参数模型，未自动展开。`);
      }
    }
    result.fields.push(...fields.values());
  }
  result.unknowns = unique(result.unknowns);
  for (const file of result.files) {
    const unsupported = /\.[jt]sx$/i.test(file) || result.unknowns.some(item => item.startsWith(`${file} `) && /语法错误|无法解析|不是合法/.test(item)) || /\.vue$/i.test(file) &&
      (result.frameworks.some(item => item.name === "vue3" && !item.supported) ||
        result.unknowns.some(item => item.startsWith(`${file} `) && /语法错误|外部|预处理/.test(item)));
    result.inventory!.push({ file, status: unsupported ? "unsupported" : "analyzed",
      reason: unsupported ? "页面绑定未完整分析；见解析问题" : "已执行静态解析；不代表业务语义已完整理解" });
  }
  result.fields.sort((a, b) => `${a.usage[0]?.component}:${a.scope}:${a.path.join(".")}:${a.role}`.localeCompare(`${b.usage[0]?.component}:${b.scope}:${b.path.join(".")}:${b.role}`, "en"));
  return demoAnalysisSchema.parse(result);
}
