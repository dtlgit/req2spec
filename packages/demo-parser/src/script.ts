import { Node, Project, SyntaxKind, ts, type SourceFile, type Type } from "ts-morph";
import type { Observation, RequestFormat, RequestHint } from "@req2spec/analysis-core";
import { inferOperation, lineLoc } from "@req2spec/analysis-core";

export interface Shape {
  type: Observation["type"];
  required: boolean | null;
  nullable: boolean;
  enum: Observation["enum"];
  source: Observation["source"];
  confidence: number;
  evidence: Observation["evidence"];
  children: Map<string, Shape>;
  items?: Shape;
  example?: Observation["example"];
}
export interface ScriptContext {
  project: Project;
  source: SourceFile;
  file: string;
  screen: string;
  sourceFiles: Map<string, { file: string; text: string }>;
  unknowns: string[];
}
export interface ScriptAnalysis {
  shapes: Map<string, Shape>;
  refs: Set<string>;
  requests: RequestHint[];
  imports: string[];
}

function evidence(node: Node, context: ScriptContext): Observation["evidence"] {
  const info = context.sourceFiles.get(node.getSourceFile().getFilePath());
  const line = node.getStartLineNumber();
  return { type: "demo", file: info?.file ?? context.file, loc: lineLoc(line),
    snippet: (info?.text ?? node.getSourceFile().getFullText()).split(/\r?\n/)[line - 1]?.trim() || node.getText().split("\n")[0]! };
}

export function shapeBase(node: Node, context: ScriptContext, source: Observation["source"] = "demo-mock"): Shape {
  return { type: "unknown", required: null, nullable: false, enum: [], source,
    confidence: source === "demo-type" ? 0.98 : 0.9, evidence: evidence(node, context), children: new Map() };
}

function typeShape(type: Type, node: Node, context: ScriptContext, depth = 0, ancestors = new Set<string>()): Shape {
  const result = shapeBase(node, context, "demo-type");
  result.required = true;
  if (depth > 12) { result.confidence = 0.5; return result; }
  if (type.isUnion()) {
    const union = type.getUnionTypes();
    const relevant = union.filter(item => !item.isNull() && !item.isUndefined());
    result.nullable = union.some(item => item.isNull());
    if (union.some(item => item.isUndefined())) result.required = false;
    if (relevant.length === 1) {
      return { ...typeShape(relevant[0]!, node, context, depth + 1, ancestors), nullable: result.nullable, required: result.required };
    }
    const literals = relevant.map(item => item.isStringLiteral() || item.isNumberLiteral()
      ? item.getLiteralValue() : item.isBooleanLiteral() ? item.getText() === "true" : undefined);
    const kinds = new Set(literals.map(item => typeof item));
    if (literals.every(item => item !== undefined) && kinds.size === 1) {
      result.type = typeof literals[0] === "string" ? "string" : typeof literals[0] === "boolean" ? "boolean" : "number";
      result.enum = literals as Observation["enum"];
      return result;
    }
    context.unknowns.push(`${context.file}:${node.getStartLineNumber()} 联合类型无法收敛为单一字段类型，保留 unknown 待确认。`);
    result.confidence = 0.5;
    return result;
  }
  if (type.isString() || type.isStringLiteral()) result.type = "string";
  else if (type.isNumber() || type.isNumberLiteral()) result.type = "number";
  else if (type.isBoolean() || type.isBooleanLiteral()) result.type = "boolean";
  else if (type.isArray()) {
    result.type = "array";
    const element = type.getArrayElementType();
    if (element) result.items = typeShape(element, node, context, depth + 1, ancestors);
  } else if (type.isObject() && !type.isAny() && !type.getCallSignatures().length) {
    const key = type.getText();
    if (ancestors.has(key)) {
      context.unknowns.push(`${context.file}:${node.getStartLineNumber()} 递归类型 ${key.slice(0, 60)} 需要人工确认展开边界。`);
      result.confidence = 0.5;
      return result;
    }
    const next = new Set([...ancestors, key]);
    result.type = "object";
    for (const property of type.getProperties()) {
      const declaration = property.getDeclarations()[0];
      if (!declaration || !context.sourceFiles.has(declaration.getSourceFile().getFilePath())) continue;
      const child = typeShape(property.getTypeAtLocation(declaration), declaration, context, depth + 1, next);
      child.required = !property.hasFlags(ts.SymbolFlags.Optional) && child.required !== false;
      result.children.set(property.getName(), child);
    }
  } else result.confidence = 0.5;
  return result;
}

function mergeTyped(typed: Shape, mock: Shape): Shape {
  const result = { ...typed, children: new Map(typed.children),
    ...(mock.example === undefined ? {} : { example: mock.example }) };
  for (const [name, child] of typed.children) {
    const fallback = mock.children.get(name);
    if (fallback) result.children.set(name, mergeTyped(child, fallback));
  }
  if (typed.items && mock.items) result.items = mergeTyped(typed.items, mock.items);
  return result;
}

function mergeSamples(first: Shape, other: Shape): Shape {
  if (first.type !== other.type) {
    if ([first.type, other.type].every(type => ["int", "number"].includes(type))) return { ...first, type: "number" };
    if (first.example === null) return { ...other, nullable: true };
    if (other.example === null) return { ...first, nullable: true };
    return { ...first, type: "unknown", enum: [], confidence: 0.5, children: new Map() };
  }
  const result = { ...first, children: new Map(first.children), nullable: first.nullable || other.nullable };
  for (const [name, child] of first.children) {
    const match = other.children.get(name);
    result.children.set(name, match ? mergeSamples(child, match) : { ...child, required: false });
  }
  for (const [name, child] of other.children) if (!first.children.has(name)) result.children.set(name, { ...child, required: false });
  if (first.items && other.items) result.items = mergeSamples(first.items, other.items);
  return result;
}

export function resolveNode(node: Node | undefined, context: ScriptContext, seen = new Set<Node>(), depth = 0): Shape | undefined {
  if (!node || depth > 12 || seen.has(node)) return undefined;
  const next = new Set([...seen, node]);
  const base = shapeBase(node, context);
  const recurse = (value: Node | undefined) => resolveNode(value, context, next, depth + 1);
  if (Node.isAsExpression(node) && node.getTypeNode()?.getText() !== "const" && node.getTypeNode()) {
    const typeNode = node.getTypeNode()!;
    const typed = typeShape(typeNode.getType(), typeNode, context);
    const mock = recurse(node.getExpression());
    return mock ? mergeTyped(typed, mock) : typed;
  }
  if (Node.isParenthesizedExpression(node) || Node.isAsExpression(node) || Node.isSatisfiesExpression(node) || Node.isNonNullExpression(node)) {
    return recurse(node.getExpression());
  }
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
    return { ...base, type: "string", required: true, example: node.getLiteralText() };
  }
  if (Node.isNumericLiteral(node)) {
    const number = Number(node.getText());
    return { ...base, type: Number.isInteger(number) ? "int" : "number", required: true, example: number };
  }
  if (node.isKind(SyntaxKind.TrueKeyword) || node.isKind(SyntaxKind.FalseKeyword)) {
    return { ...base, type: "boolean", required: true, example: node.getText() === "true" };
  }
  if (node.isKind(SyntaxKind.NullKeyword)) return { ...base, nullable: true, example: null, confidence: 0.5 };
  if (Node.isPrefixUnaryExpression(node) && node.getOperatorToken() === SyntaxKind.MinusToken) {
    const value = recurse(node.getOperand());
    if (value && typeof value.example === "number") return { ...value, example: -value.example };
  }
  if (Node.isObjectLiteralExpression(node)) {
    const result: Shape = { ...base, type: "object", required: true };
    const samples = new Map<string, NonNullable<Shape["example"]> | null>();
    let complete = true;
    for (const property of node.getProperties()) {
      if (Node.isSpreadAssignment(property)) {
        const shape = recurse(property.getExpression());
        if (shape?.type === "object") {
          for (const [name, child] of shape.children) result.children.set(name, child);
          if (shape.example && typeof shape.example === "object" && !Array.isArray(shape.example)) {
            for (const [name, value] of Object.entries(shape.example)) samples.set(name, value);
          } else complete = false;
        } else {
          complete = false;
          context.unknowns.push(`${context.file}:${property.getStartLineNumber()} 动态对象展开无法解析。`);
        }
      } else if (Node.isPropertyAssignment(property) || Node.isShorthandPropertyAssignment(property)) {
        const nameNode = property.getNameNode();
        const name = Node.isStringLiteral(nameNode) ? nameNode.getLiteralText() : property.getName();
        const value = Node.isPropertyAssignment(property) ? property.getInitializer() : property;
        const child = Node.isShorthandPropertyAssignment(property)
          ? recurse(property.getValueSymbol()?.getDeclarations()[0]) : recurse(value);
        if (child?.example !== undefined && !Node.isComputedPropertyName(nameNode)) samples.set(name, child.example);
        else complete = false;
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) {
          context.unknowns.push(`${context.file}:${property.getStartLineNumber()} 属性“${name}”不适合作为静态参数名；可解析的字典键保留在 JSON 示例，字段结构待核对。`);
          continue;
        }
        result.children.set(name, child ?? shapeBase(property, context));
      } else complete = false;
    }
    if (complete) result.example = Object.fromEntries(samples);
    return result;
  }
  if (Node.isArrayLiteralExpression(node)) {
    const elements = node.getElements().map(item => recurse(item)).filter((item): item is Shape => item !== undefined);
    const result: Shape = { ...base, type: "array", required: true };
    if (elements.length === node.getElements().length && elements.every(item => item.example !== undefined)) {
      result.example = elements.map(item => item.example!);
    }
    const first = elements[0];
    if (first) {
      result.items = { ...first, children: new Map(first.children) };
      for (const other of elements.slice(1)) {
        result.items = mergeSamples(result.items, other);
        if (result.items.type === "unknown") {
          context.unknowns.push(`${context.file}:${node.getStartLineNumber()} mock 数组项类型不一致，需要确认。`);
          break;
        }
      }
    }
    return result;
  }
  if (Node.isVariableDeclaration(node) || Node.isPropertyAssignment(node)) {
    const mock = recurse(node.getInitializer());
    if (Node.isVariableDeclaration(node) && node.getTypeNode()) {
      const typed = typeShape(node.getTypeNode()!.getType(), node.getTypeNode()!, context);
      return mock ? mergeTyped(typed, mock) : typed;
    }
    return mock;
  }
  if (Node.isIdentifier(node)) {
    let symbol = node.getSymbol();
    if (symbol?.isAlias()) symbol = symbol.getAliasedSymbol();
    return recurse(symbol?.getDeclarations()[0]);
  }
  if (Node.isExportAssignment(node)) return recurse(node.getExpression());
  if (Node.isElementAccessExpression(node)) {
    const parent = recurse(node.getExpression());
    const argument = node.getArgumentExpression();
    if (argument && Node.isStringLiteral(argument)) return parent?.children.get(argument.getLiteralText());
    if (argument && Node.isNumericLiteral(argument)) return parent?.items;
    return undefined;
  }
  if (Node.isAwaitExpression(node)) return recurse(node.getExpression());
  if (Node.isPropertyAccessExpression(node)) {
    const parent = recurse(node.getExpression());
    if (node.getName() === "value" && parent && !parent.children.has("value")) return parent;
    return parent?.children.get(node.getName());
  }
  if (Node.isCallExpression(node)) {
    const name = node.getExpression().getText().split(".").at(-1)!;
    if (["ref", "reactive", "shallowRef", "readonly", "defineProps"].includes(name)) {
      const mock = recurse(node.getArguments()[0]);
      const typeArgument = node.getTypeArguments()[0];
      if (typeArgument) {
        const typed = typeShape(typeArgument.getType(), typeArgument, context);
        return mock ? mergeTyped(typed, mock) : typed;
      }
      return mock;
    }
    if (/^(?:axios|request|api|http)\./.test(node.getExpression().getText()) && node.getTypeArguments()[0]) {
      return typeShape(node.getTypeArguments()[0]!.getType(), node.getTypeArguments()[0]!, context);
    }
    let symbol = node.getExpression().getSymbol();
    if (symbol?.isAlias()) symbol = symbol.getAliasedSymbol();
    let declaration = symbol?.getDeclarations()[0];
    if (declaration && Node.isVariableDeclaration(declaration)) declaration = declaration.getInitializer();
    if (declaration && (Node.isFunctionDeclaration(declaration) || Node.isArrowFunction(declaration))) {
      const returned = Node.isArrowFunction(declaration) && !Node.isBlock(declaration.getBody())
        ? declaration.getBody() : declaration.getFirstDescendantByKind(SyntaxKind.ReturnStatement)?.getExpression();
      return recurse(returned);
    }
  }
  if (Node.isInterfaceDeclaration(node) || Node.isTypeAliasDeclaration(node)) return typeShape(node.getType(), node, context);
  return undefined;
}

function literal(node: Node | undefined) {
  return node && (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) ? node.getLiteralText() : undefined;
}
function staticExpression(node: Node | undefined, seen = new Set<Node>()): Node | undefined {
  if (!node || seen.has(node)) return undefined;
  seen.add(node);
  if (Node.isParenthesizedExpression(node) || Node.isAsExpression(node) || Node.isSatisfiesExpression(node)) {
    return staticExpression(node.getExpression(), seen);
  }
  if (Node.isIdentifier(node)) {
    const declaration = node.getSymbol()?.getDeclarations()[0];
    if (declaration && Node.isVariableDeclaration(declaration) && declaration.getVariableStatement()?.getDeclarationKind() === "const") {
      return staticExpression(declaration.getInitializer(), seen);
    }
  }
  return node;
}
function member(node: Node | undefined, name: string): Node | undefined {
  const value = staticExpression(node);
  if (!value || !Node.isObjectLiteralExpression(value)) return undefined;
  const property = value.getProperty(name);
  if (property && Node.isPropertyAssignment(property)) return property.getInitializer();
  if (property && Node.isShorthandPropertyAssignment(property)) {
    const declaration = property.getValueSymbol()?.getDeclarations()[0];
    if (declaration && Node.isVariableDeclaration(declaration) && declaration.getVariableStatement()?.getDeclarationKind() === "const") {
      return declaration.getInitializer();
    }
    return property.getNameNode();
  }
  return undefined;
}
function requestFormat(body: Node | undefined, config: Node | undefined, call: Node, context: ScriptContext): RequestFormat {
  const headers = member(config, "headers");
  const headerShape = resolveNode(headers, context);
  const header = [...(headerShape?.children ?? [])].find(([name]) => name.toLowerCase() === "content-type")?.[1];
  const contentType = typeof header?.example === "string" ? header.example : undefined;
  const value = staticExpression(body);
  let encoding: RequestFormat["encoding"] = !body ? "none" : "unknown";
  if (value && Node.isCallExpression(value) && value.getExpression().getText() === "JSON.stringify") encoding = "json";
  else if (value && Node.isNewExpression(value) && value.getExpression().getText() === "FormData") encoding = "multipart";
  else if (value && Node.isNewExpression(value) && value.getExpression().getText() === "URLSearchParams") encoding = "urlencoded";
  else if (value && Node.isCallExpression(value) && Node.isPropertyAccessExpression(value.getExpression())) {
    const expression = value.getExpression().asKindOrThrow(SyntaxKind.PropertyAccessExpression);
    const receiver = staticExpression(expression.getExpression());
    if (expression.getName() === "toString" && receiver && Node.isNewExpression(receiver)
      && receiver.getExpression().getText() === "URLSearchParams") encoding = "urlencoded";
  } else if (literal(value) !== undefined) encoding = "unknown";
  if (encoding === "unknown" && contentType) {
    const media = contentType.split(";")[0]!.trim().toLowerCase();
    encoding = media === "application/json" || media.endsWith("+json") ? "json"
      : media === "application/x-www-form-urlencoded" ? "urlencoded"
        : media === "multipart/form-data" ? "multipart"
          : media === "text/xml" ? "xml" : "unknown";
  }
  return { encoding, ...(contentType ? { contentType } : {}), evidence: header?.evidence ?? evidence(body ?? call, context) };
}

export function analyzeScript(context: ScriptContext): ScriptAnalysis {
  const result: ScriptAnalysis = { shapes: new Map(), refs: new Set(), requests: [], imports: [] };
  for (const declaration of context.source.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    if (!Node.isIdentifier(declaration.getNameNode())) {
      context.unknowns.push(`${context.file}:${declaration.getStartLineNumber()} 解构变量需人工确认字段来源。`);
      continue;
    }
    const shape = resolveNode(declaration, context);
    if (shape) result.shapes.set(declaration.getName(), shape);
    const initializer = declaration.getInitializer();
    if (initializer && Node.isCallExpression(initializer) && /(?:^|\.)ref$|shallowRef$/.test(initializer.getExpression().getText())) {
      result.refs.add(declaration.getName());
    }
  }
  for (const call of context.source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() === "defineProps") {
      const shape = resolveNode(call, context);
      if (shape?.type === "object") for (const [name, child] of shape.children) result.shapes.set(name, child);
    }
  }
  for (const method of context.source.getDescendantsOfKind(SyntaxKind.MethodDeclaration)) {
    if (method.getName() !== "data") continue;
    const returned = method.getFirstDescendantByKind(SyntaxKind.ReturnStatement)?.getExpression();
    const shape = resolveNode(returned, context);
    if (shape?.type === "object") for (const [name, child] of shape.children) result.shapes.set(name, child);
  }
  for (const object of context.source.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
    const props = object.getProperty("props")?.asKind(SyntaxKind.PropertyAssignment)?.getInitializer();
    if (!props || !Node.isObjectLiteralExpression(props)) continue;
    for (const property of props.getProperties()) {
      if (!Node.isPropertyAssignment(property)) continue;
      const definition = property.getInitializer();
      const declared = definition && Node.isObjectLiteralExpression(definition)
        ? definition.getProperty("type")?.asKind(SyntaxKind.PropertyAssignment)?.getInitializer() : definition;
      const type: Shape["type"] = declared?.getText() === "String" ? "string" : declared?.getText() === "Number" ? "number"
        : declared?.getText() === "Boolean" ? "boolean" : declared?.getText() === "Array" ? "array"
          : declared?.getText() === "Object" ? "object" : "unknown";
      result.shapes.set(property.getName(), { ...shapeBase(property, context, "demo-binding"), type, confidence: type === "unknown" ? 0.55 : 0.8 });
    }
  }
  for (const declaration of context.source.getImportDeclarations()) {
    result.imports.push(declaration.getModuleSpecifierValue());
    for (const binding of [declaration.getDefaultImport(), ...declaration.getNamedImports().map(item => item.getAliasNode() ?? item.getNameNode())]) {
      if (!binding) continue;
      const shape = resolveNode(binding, context);
      if (shape) result.shapes.set(binding.getText(), shape);
    }
  }
  for (const call of context.source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expression = call.getExpression().getText();
    const args = call.getArguments();
    const dot = /^(?:axios|request|api|http)\.(get|post|put|patch|delete|head|options)$/i.exec(expression);
    const direct = ["fetch", "request", "axios"].includes(expression);
    if (!dot && !direct) continue;
    const first = staticExpression(args[0]);
    let route = literal(first);
    let method = (dot?.[1]?.toUpperCase() ?? "GET") as RequestHint["method"];
    let payload = args[1];
    let configPayload = false;
    let config = dot && ["get", "delete", "head", "options"].includes(dot[1]!.toLowerCase()) ? args[1] : args[2];
    if (first && Node.isObjectLiteralExpression(first)) {
      route = literal(staticExpression(member(first, "url")));
      payload = first;
      configPayload = true;
    } else if (direct && payload) {
      configPayload = true;
      const options = staticExpression(payload);
      if (!options || !Node.isObjectLiteralExpression(options)) {
        context.unknowns.push(`${context.file}:${call.getStartLineNumber()} 请求配置为动态表达式，HTTP 方法和请求格式需确认。`);
        continue;
      }
    }
    if (configPayload) {
      config = payload;
      const declared = member(config, "method");
      const explicitMethod = literal(staticExpression(declared));
      if (declared && !explicitMethod) {
        context.unknowns.push(`${context.file}:${call.getStartLineNumber()} 请求 method 为动态表达式，HTTP 方法需确认。`);
        continue;
      }
      method = (explicitMethod ?? "GET").toUpperCase() as RequestHint["method"];
    }
    if (!route || !/^\/[^?#\s]*$/.test(route) || !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(method)) {
      context.unknowns.push(`${context.file}:${call.getStartLineNumber()} 请求 URL/method 为动态表达式或非相对路径，需人工确认。`);
      continue;
    }
    let response = call.getParent();
    if (Node.isAwaitExpression(response)) response = response.getParent();
    const responseScopes = Node.isVariableDeclaration(response) ? [response.getName()]
      : Node.isBinaryExpression(response) ? expressionPaths(response.getLeft().getText()).map(value => value.root) : [];
    const configOnly = configPayload || Boolean(dot && ["get", "delete", "head", "options"].includes(dot[1]!.toLowerCase()));
    const body = member(config, "body") ?? member(config, "data") ?? (configOnly ? undefined : payload);
    const query = member(config, "params");
    const key = `${method} ${route}`;
    const enclosing = call.getFirstAncestor(ancestor => Node.isFunctionDeclaration(ancestor) || Node.isMethodDeclaration(ancestor));
    const operation = inferOperation(enclosing && (Node.isFunctionDeclaration(enclosing) || Node.isMethodDeclaration(enclosing))
      ? enclosing.getName() ?? route : route);
    result.requests.push({ key, name: key, method, path: route, file: context.file, screen: context.screen,
      ...(operation ? { operation } : {}),
      inputScopes: [], inputBindings: [], requestFormat: requestFormat(body, config, call, context),
      responseScopes, evidence: evidence(call, context) });
    const hint = result.requests.at(-1)!;
    for (const [input, location] of [[query, "query"], [body, "body"]] as const) {
      if (!input) continue;
      const value = staticExpression(input);
      const data = value && Node.isCallExpression(value) && value.getExpression().getText() === "JSON.stringify"
        ? value.getArguments()[0] : input;
      if (!data) continue;
      hint.inputBindings!.push(...expressionPaths(data.getText()).filter(value => result.shapes.has(value.root))
        .map(value => ({ scope: value.root, path: result.refs.has(value.root) && value.path[0] === "value" ? value.path.slice(1) : value.path, location })));
      if (Node.isIdentifier(data) && result.shapes.has(data.getText())) hint.inputScopes.push(data.getText());
      else {
        const shape = resolveNode(data, context);
        if (shape?.type === "object" && shape.children.size) {
          const scope = `request_${call.getStartLineNumber()}_${location}`;
          result.shapes.set(scope, shape);
          hint.inputScopes.push(scope);
          hint.inputBindings!.push({ scope, path: [], location });
        }
      }
    }
  }
  return result;
}

export function expressionPaths(expression: string): { root: string; path: string[] }[] {
  const source = ts.createSourceFile("expression.ts", `(${expression})`, ts.ScriptTarget.Latest, true);
  const result = new Map<string, { root: string; path: string[] }>();
  function chain(node: ts.Node): { root: string; path: string[] } | undefined {
    if (ts.isIdentifier(node)) return { root: node.text, path: [] };
    if (ts.isPropertyAccessExpression(node)) {
      const parent = chain(node.expression);
      return parent ? { root: parent.root, path: [...parent.path, node.name.text] } : undefined;
    }
    if (ts.isElementAccessExpression(node)) {
      const parent = chain(node.expression);
      const arg = node.argumentExpression;
      if (!parent || !arg) return undefined;
      if (ts.isStringLiteral(arg)) return { root: parent.root, path: [...parent.path, arg.text] };
      if (ts.isNumericLiteral(arg)) return { root: parent.root, path: [...parent.path, "$item"] };
    }
    return undefined;
  }
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression)) visit(node.expression.expression);
      node.arguments.forEach(visit);
      return;
    }
    const value = chain(node);
    if (value && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) {
      result.set(`${value.root}.${value.path.join(".")}`, value);
      return;
    }
    if (ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node.parent) && !ts.isCallExpression(node.parent)) {
      result.set(node.text, { root: node.text, path: [] });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...result.values()];
}
