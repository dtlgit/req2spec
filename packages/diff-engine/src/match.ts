import { AnalysisError } from "@req2spec/analysis-core";
import type { Contract } from "@req2spec/schema";
import { compare, routeKey, stable, type Embeddings, type MappingData, type Mapping, type DiffResult } from "./models.js";
import { flatten, type Endpoint, type Node, type Direction } from "./fields.js";

export const normalizeName = (name: string) => {
  const normalized = name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll("-", "_").toLowerCase();
  return normalized === "uid" ? "user_id" : normalized;
};
export function namingConforms(name: string, style: NonNullable<MappingData["namingStyle"]>): boolean {
  if (name.startsWith("$")) return true;
  const patterns = {
    snake_case: /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/,
    camelCase: /^[a-z][A-Za-z0-9]*$/,
    PascalCase: /^[A-Z][A-Za-z0-9]*$/,
    "kebab-case": /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/,
    preserve: /$^/,
  };
  return patterns[style].test(name);
}
const normalizePath = (value: string) => value.replace(/[A-Za-z_][A-Za-z0-9_-]*/g, normalizeName);
const shapePath = (value: string) => normalizePath(value).replaceAll("[]", "");
const template = (route: Endpoint) => `${route.method} ${route.path.replace(/\{[^{}]+\}/g, "{parameter}")}`;
export interface EndpointPair { frontend: Endpoint; backend: Endpoint; tier: "exact" | "normalized" | "confirmed" }
export interface FieldPair { frontend: Node; backend: Node; tier: "exact" | "normalized" | "confirmed" | "nesting"; mapping?: Extract<Mapping, { kind: "field" }> }

export function matchEndpoints(frontend: Contract, backend: Contract, data: MappingData, notices: string[]) {
  const front = [...frontend.endpoints].sort((a, b) => compare(routeKey(a), routeKey(b)));
  const back = [...backend.endpoints].sort((a, b) => compare(routeKey(a), routeKey(b)));
  const matchedF = new Set<Endpoint>();
  const matchedB = new Set<Endpoint>();
  const pairs: EndpointPair[] = [];
  const confirmed = new Map(data.entries.map(entry => [routeKey(entry.mapping.frontend), routeKey(entry.mapping.backend)]));
  for (const f of front) {
    const key = confirmed.get(routeKey(f));
    if (!key) continue;
    const b = back.find(endpoint => routeKey(endpoint) === key);
    if (b && !matchedB.has(b)) { pairs.push({ frontend: f, backend: b, tier: "confirmed" }); matchedF.add(f); matchedB.add(b); }
    else notices.push(`STALE_ENDPOINT_MAPPING: ${routeKey(f)}`);
  }
  for (const tier of ["exact", "normalized"] as const) for (const f of front) {
    if (matchedF.has(f) || confirmed.has(routeKey(f))) continue;
    const key = tier === "exact" ? routeKey : template;
    const candidates = back.filter(b => !matchedB.has(b) && key(f) === key(b));
    const competing = front.filter(other => !matchedF.has(other) && key(other) === key(f));
    if (candidates.length === 1 && competing.length === 1) {
      const b = candidates[0]!;
      pairs.push({ frontend: f, backend: b, tier }); matchedF.add(f); matchedB.add(b);
    } else if (candidates.length > 0) notices.push(`AMBIGUOUS_ENDPOINT_MATCH: ${routeKey(f)}`);
  }
  return { pairs, frontendOnly: front.filter(f => !matchedF.has(f)), backendOnly: back.filter(b => !matchedB.has(b)) };
}
export function matchFields(pair: EndpointPair, direction: Direction, data: MappingData, notices: string[]) {
  const front = flatten(pair.frontend, direction);
  const back = flatten(pair.backend, direction);
  const matchedF = new Set<Node>();
  const matchedB = new Set<Node>();
  const pairs: FieldPair[] = [];
  const mappings = data.entries.flatMap(entry => entry.mapping.kind === "field" && entry.mapping.direction === direction
    && routeKey(entry.mapping.frontend) === routeKey(pair.frontend) && routeKey(entry.mapping.backend) === routeKey(pair.backend) ? [entry.mapping] : []);
  const reservedF = new Set(mappings.map(mapping => mapping.frontendPath));
  const reservedB = new Set(mappings.map(mapping => mapping.backendPath));
  const staleF: string[] = [], staleB: string[] = [];
  const descendant = (at: string, parent: string) => [".", "[]", "|"].some(marker => at.startsWith(parent + marker));
  const blockedF = (node: Node) => reservedF.has(node.path) || staleF.some(at => descendant(node.path, at));
  const blockedB = (node: Node) => reservedB.has(node.path) || staleB.some(at => descendant(node.path, at));
  for (const mapping of mappings) {
    const f = front.find(node => node.path === mapping.frontendPath);
    const b = back.find(node => node.path === mapping.backendPath);
    if (f && b && !matchedF.has(f) && !matchedB.has(b)) {
      pairs.push({ frontend: f, backend: b, tier: "confirmed", mapping }); matchedF.add(f); matchedB.add(b);
    } else {
      notices.push(`STALE_FIELD_MAPPING: ${routeKey(pair.frontend)} ${direction}.${mapping.frontendPath}`);
      staleF.push(mapping.frontendPath); staleB.push(mapping.backendPath);
    }
  }
  for (const f of front) {
    if (matchedF.has(f) || blockedF(f)) continue;
    const parents = mappings.filter(mapping => descendant(f.path, mapping.frontendPath))
      .sort((a, b) => b.frontendPath.length - a.frontendPath.length);
    const parent = parents[0];
    if (!parent || !pairs.some(value => value.mapping === parent)) continue;
    const b = back.find(node => node.path === parent.backendPath + f.path.slice(parent.frontendPath.length));
    if (b && !matchedB.has(b) && !blockedB(b)) { pairs.push({ frontend: f, backend: b, tier: "confirmed" }); matchedF.add(f); matchedB.add(b); }
  }
  for (const tier of ["exact", "normalized", "nesting"] as const) {
    const key = tier === "exact" ? (node: Node) => node.path
      : tier === "normalized" ? (node: Node) => normalizePath(node.path) : (node: Node) => shapePath(node.path);
    for (const f of front) {
      if (matchedF.has(f) || blockedF(f)) continue;
      const candidates = back.filter(b => !matchedB.has(b) && !blockedB(b) && b.namespace === f.namespace && key(f) === key(b));
      const competing = front.filter(other => !matchedF.has(other) && !blockedF(other) && key(other) === key(f));
      if (candidates.length === 1 && competing.length === 1) {
        const b = candidates[0]!;
        pairs.push({ frontend: f, backend: b, tier }); matchedF.add(f); matchedB.add(b);
      } else if (candidates.length > 0) notices.push(`AMBIGUOUS_FIELD_MATCH: ${routeKey(pair.frontend)} ${direction}.${f.path}`);
    }
  }
  return { pairs, frontendOnly: front.filter(f => !matchedF.has(f)), backendOnly: back.filter(b => !matchedB.has(b)),
    staleFrontend: front.filter(node => staleF.some(at => node.path === at || descendant(node.path, at))).map(node => node.path) };
}
const vectorKey = (entry: Embeddings["frontend"][number]) => `${routeKey(entry.endpoint)}:${entry.direction}:${entry.fieldPath}`;
export function validateEmbeddings(embeddings: Embeddings, frontend: Contract, backend: Contract) {
  let dimension = 0;
  for (const side of ["frontend", "backend"] as const) {
    const seen = new Set<string>();
    for (const entry of embeddings[side]) {
      const key = vectorKey(entry);
      if (seen.has(key)) throw new AnalysisError("INVALID_INPUT", "Embedding field selectors must be unique");
      seen.add(key);
      const endpoint = (side === "frontend" ? frontend : backend).endpoints.find(value => routeKey(value) === routeKey(entry.endpoint));
      if (!endpoint || !flatten(endpoint, entry.direction).some(node => node.path === entry.fieldPath)) throw new AnalysisError("INVALID_INPUT", "Embedding selector does not identify a documented field");
      dimension ||= entry.vector.length;
      if (entry.vector.length !== dimension || entry.vector.every(value => value === 0)) throw new AnalysisError("INVALID_INPUT", "Embedding vectors must share dimensions and have nonzero magnitude");
    }
  }
}
function cosine(a: number[], b: number[]) {
  // Scale before accumulating so large finite vector coordinates cannot overflow.
  const as = Math.max(...a.map(Math.abs)), bs = Math.max(...b.map(Math.abs));
  const av = a.map(value => value / as), bv = b.map(value => value / bs);
  const dot = av.reduce((sum, value, index) => sum + value * bv[index]!, 0);
  const score = dot / Math.sqrt(av.reduce((sum, value) => sum + value * value, 0) * bv.reduce((sum, value) => sum + value * value, 0));
  return Math.max(-1, Math.min(1, Math.round(score * 1e12) / 1e12));
}
export function semanticCandidates(pair: EndpointPair, direction: Direction, f: Node[], b: Node[], embeddings?: Embeddings): DiffResult["semanticCandidates"] {
  if (!embeddings) return [];
  const vectors = (side: "frontend" | "backend", endpoint: Endpoint) => new Map(embeddings[side]
    .filter(entry => routeKey(entry.endpoint) === routeKey(endpoint) && entry.direction === direction).map(entry => [entry.fieldPath, entry.vector]));
  const fv = vectors("frontend", pair.frontend), bv = vectors("backend", pair.backend);
  const dimension = embeddings.frontend[0]?.vector.length ?? 0;
  if (fv.size * bv.size * dimension > 10_000_000) throw new AnalysisError("INPUT_TOO_LARGE", "Embedding comparison exceeds the operation budget");
  const scores = f.filter(node => node.leaf && fv.has(node.path)).flatMap(front => b
    .filter(back => back.leaf && back.namespace === front.namespace && bv.has(back.path))
    .map(back => ({ front, back, score: cosine(fv.get(front.path)!, bv.get(back.path)!) })));
  return f.flatMap(front => {
    const candidates = scores.filter(item => item.front === front).sort((a, b) => b.score - a.score || compare(a.back.path, b.back.path));
    const best = candidates[0];
    if (!best || best.score < embeddings.threshold || (candidates[1] && best.score - candidates[1].score < embeddings.margin)) return [];
    const reverse = scores.filter(item => item.back === best.back).sort((a, b) => b.score - a.score || compare(a.front.path, b.front.path));
    if (reverse[0]?.front !== front || (reverse[1] && best.score - reverse[1].score < embeddings.margin)) return [];
    return [{ frontend: { method: pair.frontend.method, path: pair.frontend.path }, backend: { method: pair.backend.method, path: pair.backend.path },
      direction, frontendPath: front.path, backendPath: best.back.path, score: best.score, needsHumanConfirm: true as const }];
  }).sort((a, b) => compare(stable(a), stable(b)));
}
