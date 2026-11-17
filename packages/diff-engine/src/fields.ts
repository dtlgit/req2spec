import { contractSchema, usageSchema, type Contract, type Field } from "@req2spec/schema";
import { AnalysisError } from "@req2spec/analysis-core";
import { compare, stable, type DiffItem } from "./models.js";

export type Endpoint = Contract["endpoints"][number];
export type Direction = "request" | "response";
export interface Node { path: string; field: Field; ancestors: Field[]; namespace: string; leaf: boolean }

function shape(field: Field): unknown {
  return { type: field.type, required: field.required, nullable: field.nullable, enum: [...field.enum].sort((a, b) => compare(stable(a), stable(b))),
    ...(field.type === "object" ? { children: field.children.map(child => ({ name: child.name, shape: shape(child) })).sort((a, b) => compare(a.name, b.name)) } : {}),
    ...(field.type === "array" ? { items: shape(field.items) } : {}),
    ...(field.type === "union" ? { variants: field.variants.map(shape).sort((a, b) => compare(stable(a), stable(b))) } : {}) };
}
export function flatten(endpoint: Endpoint, direction: Direction): Node[] {
  const result: Node[] = [];
  function visit(field: Field, at: string, ancestors: Field[], namespace: string) {
    if (ancestors.length > 48 || result.length >= 2000) throw new AnalysisError("INPUT_TOO_LARGE", "Endpoint fields exceed the depth/node diff limit");
    const children = field.type === "object" ? field.children : field.type === "array" ? [field.items]
      : field.type === "union" ? [...field.variants].sort((a, b) => compare(stable(shape(a)), stable(shape(b)))) : [];
    result.push({ field, path: at, ancestors, namespace, leaf: !children.length });
    children.forEach((child, index) => visit(child,
      field.type === "array" ? `${at}[]` : field.type === "union" ? `${at}|${index}` : `${at}.${child.name}`, [...ancestors, field], namespace));
  }
  [...endpoint[direction].fields].sort((a, b) => compare(`${a.location ?? ""}:${a.name}`, `${b.location ?? ""}:${b.name}`))
    .forEach(field => {
      const namespace = direction === "request" ? field.location ?? "body" : "";
      visit(field, namespace ? `${namespace}:${field.name}` : field.name, [], namespace);
    });
  return result;
}
export function validatePair(frontend: unknown, backend: unknown) {
  const front = contractSchema.parse(frontend);
  const back = contractSchema.parse(backend);
  if (front.meta.side !== "frontend" || back.meta.side !== "backend") throw new AnalysisError("INVALID_INPUT", "Expected frontend baseline and backend document in that order");
  if (front.meta.project !== back.meta.project) throw new AnalysisError("INVALID_INPUT", "Both contracts must belong to the same project");
  return { frontend: front, backend: back };
}
export function snapshot(node: Node) {
  const { type, required, nullable, enum: values, role, desc, evidence, confidence, parseConfidence } = node.field;
  return { path: node.path, type, required, nullable, enum: [...values].sort((a, b) => compare(stable(a), stable(b))),
    role, desc, evidence, confidence, ...(parseConfidence ? { parseConfidence } : {}) };
}
export function impacts(endpoint: Endpoint | undefined, node?: Node): DiffItem["impacts"] {
  if (!endpoint) return [{ precision: "unavailable" }];
  const usageFields = node ? [node.field, ...[...node.ancestors].reverse()] : [];
  for (const field of usageFields) {
    const raw = field.extensions?.["x-usage"];
    const usages = Array.isArray(raw) ? raw.flatMap(value => {
      const parsed = usageSchema.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    }) : [];
    if (usages.length) return [...new Map(usages.map(usage => [stable(usage), usage])).values()]
      .sort((a, b) => compare(stable(a), stable(b))).map(usage => ({ precision: "field" as const, usage, evidence: node?.field.evidence ?? field.evidence }));
  }
  return endpoint.usage.length ? [...endpoint.usage].sort((a, b) => compare(stable(a), stable(b)))
    .map(usage => ({ precision: "endpoint" as const, usage, ...(node ? { evidence: node.field.evidence } : {}) }))
    : [{ precision: "unavailable", ...(node ? { evidence: node.field.evidence } : {}) }];
}
export function uncertainty(endpoint: Endpoint | undefined, node?: Node, direction?: Direction): string[] {
  const reasons: string[] = [];
  if (endpoint && (endpoint.parseConfidence === "low" || endpoint.pathConfidence < 0.7 || endpoint.extensions?.["x-proposed"] === true)) reasons.push("LOW_CONFIDENCE_ENDPOINT");
  if (endpoint && direction) {
    const variants = endpoint.extensions?.[direction === "response" ? "x-responses" : "x-request-bodies"];
    if (Array.isArray(variants) && variants.length > 1) reasons.push("ALTERNATIVE_BRANCH_SELECTION_REQUIRES_REVIEW");
  }
  if (node) for (const field of [node.field, ...node.ancestors]) {
    if (field.confidence < 0.7 || field.parseConfidence === "low") reasons.push("LOW_CONFIDENCE_FIELD");
    if (field.type === "unknown") reasons.push("UNKNOWN_TYPE");
    if (field.type === "union") reasons.push("UNION_REQUIRES_REVIEW");
    if (field.extensions?.["x-implicit-container"] === true) reasons.push("IMPLICIT_CONTAINER");
  }
  return reasons;
}
export const requiredUnknown = (node: Node) => node.field.extensions?.["x-required-unknown"] === true
  || node.field.extensions?.["x-required-from-example"] === true || node.field.extensions?.["x-required-known"] === false;
export const nullableUnknown = (node: Node) => node.field.extensions?.["x-nullable-known"] === false;
