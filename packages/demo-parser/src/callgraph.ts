import { Node, SyntaxKind, type SourceFile } from "ts-morph";
import { lineLoc, type Interaction, type RequestHint } from "@req2spec/analysis-core";
import type { ScriptContext } from "./script.js";

function callable(node: Node): Node | undefined {
  if (Node.isFunctionDeclaration(node) || Node.isArrowFunction(node) || Node.isFunctionExpression(node)) return node;
  if (Node.isVariableDeclaration(node)) {
    const initializer = node.getInitializer();
    if (initializer && (Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer))) return initializer;
  }
  return undefined;
}
export function traceInteraction(interaction: Interaction, sources: SourceFile[],
  sourceFiles: ScriptContext["sourceFiles"], requests: RequestHint[]) {
  const name = /^([A-Za-z_$]\w*)(?:\(\s*(?:\$event)?\s*\))?$/.exec(interaction.handler.trim())?.[1];
  if (!name) return;
  const declarations = sources.flatMap(source => [source.getFunction(name), source.getVariableDeclaration(name)].filter(Boolean));
  const imported = sources.flatMap(source => source.getImportDeclarations().flatMap(item => item.getNamedImports()
    .filter(item => (item.getAliasNode()?.getText() ?? item.getName()) === name)
    .flatMap(item => item.getNameNode().getSymbol()?.getAliasedSymbol()?.getDeclarations() ?? [])));
  const roots = [...declarations, ...imported].filter((node): node is Node => Boolean(node)).map(callable).filter((node): node is Node => Boolean(node));
  if (roots.length !== 1) return;
  const seen = new Set<Node>(), keys = new Set<string>();
  const evidence: NonNullable<Interaction["requestEvidence"]> = [];
  function visit(fn: Node, depth: number) {
    if (depth > 8 || seen.size >= 64 || seen.has(fn) || !sourceFiles.has(fn.getSourceFile().getFilePath())) return;
    seen.add(fn);
    const body = Node.isFunctionDeclaration(fn) || Node.isFunctionExpression(fn) || Node.isArrowFunction(fn) ? fn.getBody() : undefined;
    if (!body) return;
    for (const call of body.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const owner = call.getFirstAncestor(node => Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node) || Node.isArrowFunction(node));
      // A nested callback's body is not a proven direct invocation by this handler.
      if (owner !== fn) continue;
      const info = sourceFiles.get(call.getSourceFile().getFilePath())!;
      const line = call.getStartLineNumber(), loc = lineLoc(line);
      const expression = call.getExpression();
      const routes = call.getArguments().filter(Node.isStringLiteral).map(arg => arg.getLiteralText());
      const reached = requests.filter(request => request.file === info.file && request.evidence.loc === loc &&
        (routes.includes(request.path) || call.getText().includes(`"${request.path}"`) || call.getText().includes(`'${request.path}'`)));
      reached.forEach(request => keys.add(request.key));
      const symbol = expression.getSymbol();
      const target = (symbol?.getAliasedSymbol() ?? symbol)?.getDeclarations().map(callable).filter((node): node is Node => Boolean(node)) ?? [];
      if (reached.length || target.length === 1) {
        evidence.push({ type: "demo", file: info.file, loc,
          snippet: info.text.split(/\r?\n/)[line - 1]!.trim() });
      }
      if (target.length === 1) visit(target[0]!, depth + 1);
    }
  }
  visit(roots[0]!, 0);
  if (keys.size) {
    interaction.requestKeys = [...keys].sort();
    interaction.requestEvidence = [...new Map(evidence.map(item => [JSON.stringify(item), item])).values()];
    interaction.reason = "事件处理函数存在静态可达请求；分支、运行时条件和副作用未执行验证";
  }
}
