import { z } from "zod";
import { AnalysisError, sha256 } from "@req2spec/analysis-core";
import { contractStructureSchema, evidenceSchema, usageSchema, FIELD_TYPES, HTTP_METHODS, ROLES } from "@req2spec/schema";

export const DIFF_TYPES = ["MISSING_IN_BACKEND", "TYPE_MISMATCH", "NESTING_MISMATCH", "REQUIRED_MISMATCH",
  "ENUM_MISMATCH", "SEMANTIC_GAP", "NAMING_MISMATCH", "EXTRA_IN_BACKEND"] as const;
export const routeSchema = z.strictObject({ method: z.enum(HTTP_METHODS), path: z.string().regex(/^\/[^?#\s]*$/) });
export const directionSchema = z.enum(["request", "response"]);
const text = z.string().trim().min(1).max(4096);
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const fieldPathSchema = z.string().max(2048).regex(/^(?:(?:path|query|body|header|cookie):)?[A-Za-z_][A-Za-z0-9_-]*(?:(?:\[\]|\|\d+)|\.[A-Za-z_][A-Za-z0-9_-]*)*$/);
export const scalarSchema = z.enum(["string", "int", "number", "boolean"]);
export const conversionSchema = z.strictObject({
  from: scalarSchema, to: scalarSchema, rationale: text, usage: usageSchema,
});
const mappingBase = { frontend: routeSchema, backend: routeSchema };
export const mappingSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...mappingBase, kind: z.literal("endpoint") }),
  z.strictObject({ ...mappingBase, kind: z.literal("field"), direction: directionSchema,
    frontendPath: fieldPathSchema, backendPath: fieldPathSchema, conversion: conversionSchema.optional() }),
]);
export type Mapping = z.infer<typeof mappingSchema>;
export const mappingEntrySchema = z.strictObject({
  mapping: mappingSchema, confirmedBy: text, reason: text,
});
export const mappingDataSchema = z.strictObject({
  mappingVersion: z.literal("0.1"), project: text,
  namingStyle: contractStructureSchema.shape.conventions.shape.namingStyle.optional(),
  entries: z.array(mappingEntrySchema).max(5000),
});
export type MappingData = z.infer<typeof mappingDataSchema>;
export const confirmInputSchema = z.strictObject({
  frontend: contractStructureSchema, backend: contractStructureSchema,
  mappingDirectory: text.optional(), confirmations: z.array(mappingSchema).min(1).max(500),
  confirmed: z.literal(true), confirmedBy: text, reason: text, expectedRevision: hash.optional(),
  namingStyle: contractStructureSchema.shape.conventions.shape.namingStyle.optional(),
});
export const mappingResultSchema = z.strictObject({
  project: text, revision: hash, entryCount: z.number().int().nonnegative(), changed: z.boolean(),
});
const vectorEntrySchema = z.strictObject({
  endpoint: routeSchema, direction: directionSchema, fieldPath: fieldPathSchema,
  vector: z.array(z.number().finite()).min(1).max(4096),
});
export const embeddingsSchema = z.strictObject({
  model: text, threshold: z.number().min(0).max(1).default(0.9), margin: z.number().min(0).max(1).default(0.05),
  frontend: z.array(vectorEntrySchema).max(1000), backend: z.array(vectorEntrySchema).max(1000),
});
export type Embeddings = z.infer<typeof embeddingsSchema>;
export const diffInputSchema = z.strictObject({
  frontend: contractStructureSchema, backend: contractStructureSchema,
  mappingDirectory: text.optional(), embeddings: embeddingsSchema.optional(),
});
const endpointRefSchema = routeSchema.extend({ id: z.string().regex(/^EP-\d{3,}$/) });
export const fieldSnapshotSchema = z.strictObject({
  path: fieldPathSchema, type: z.enum(FIELD_TYPES), required: z.boolean(), nullable: z.boolean(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
  role: z.enum(ROLES), desc: z.string(), evidence: evidenceSchema,
  confidence: z.number().min(0).max(1), parseConfidence: z.enum(["high", "medium", "low"]).optional(),
});
export const impactSchema = z.strictObject({
  precision: z.enum(["field", "endpoint", "unavailable"]),
  usage: usageSchema.optional(), evidence: evidenceSchema.optional(),
});
export const matchTierSchema = z.enum(["exact", "normalized", "confirmed", "nesting", "semantic", "none"]);
export const diffItemSchema = z.strictObject({
  id: z.string().regex(/^D-\d{3,}$/), type: z.enum(DIFF_TYPES), severity: z.enum(["P0", "P1", "P2"]),
  needsHumanConfirm: z.boolean(), reviewReasons: z.array(text),
  endpoint: z.strictObject({ frontend: endpointRefSchema.optional(), backend: endpointRefSchema.optional() }),
  direction: directionSchema.optional(), frontend: fieldSnapshotSchema.optional(), backend: fieldSnapshotSchema.optional(),
  match: matchTierSchema, facts: z.strictObject({ property: text, frontend: z.json().optional(), backend: z.json().optional() }),
  impacts: z.array(impactSchema),
  suggestions: z.strictObject({ backend: text, frontend: text }),
});
export type DiffItem = z.infer<typeof diffItemSchema>;
export const diffResultSchema = z.strictObject({
  diffVersion: z.literal("0.1"), project: text,
  baseline: z.strictObject({ frontend: hash, backend: hash, mappingRevision: hash,
    frontendGeneratedAt: text, backendGeneratedAt: text, embeddingHash: hash.optional(), embeddingModel: text.optional() }),
  summary: z.strictObject({
    total: z.number().int().nonnegative(), confirmedP0: z.number().int().nonnegative(),
    confirmedP1: z.number().int().nonnegative(), confirmedP2: z.number().int().nonnegative(),
    reviewRequired: z.number().int().nonnegative(), reviewP0: z.number().int().nonnegative(),
    byType: z.object(Object.fromEntries(DIFF_TYPES.map(type => [type, z.number().int().nonnegative()])) as Record<typeof DIFF_TYPES[number], z.ZodNumber>),
    conclusion: z.enum(["blocked", "review-required", "no-confirmed-blockers"]),
  }),
  differences: z.array(diffItemSchema),
  matches: z.array(z.strictObject({
    frontend: routeSchema, backend: routeSchema, direction: directionSchema,
    frontendPath: fieldPathSchema, backendPath: fieldPathSchema, tier: matchTierSchema,
    conversion: conversionSchema.optional(),
  })),
  semanticCandidates: z.array(z.strictObject({
    frontend: routeSchema, backend: routeSchema, direction: directionSchema, frontendPath: fieldPathSchema,
    backendPath: fieldPathSchema, score: z.number().min(-1).max(1), needsHumanConfirm: z.literal(true),
  })),
  notices: z.array(text),
});
export type DiffResult = z.infer<typeof diffResultSchema>;
export const renderInputSchema = z.strictObject({
  diff: diffResultSchema,
  feature: text.optional(),
  sourcePaths: z.strictObject({
    demoRoot: text.optional(), prdFile: text.optional(),
    requirementFiles: z.record(z.string(), text).optional(),
    requirementLocations: z.record(z.string(), z.strictObject({
      format: z.enum(["text", "markdown", "docx", "xlsx"]),
      locations: z.array(z.strictObject({ loc: text, sourceLoc: text })),
    })).optional(),
  }).optional(),
});

export const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, child]) => child !== undefined)
    .sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
};
export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const digest = (value: unknown) => sha256(stable(value));
export const routeKey = (route: z.infer<typeof routeSchema>) => `${route.method} ${route.path}`;
export function checkBudget(value: unknown) {
  let nodes = 0;
  const stack: { value: unknown; depth: number; exit?: boolean }[] = [{ value, depth: 0 }];
  const active = new Set<object>();
  while (stack.length) {
    const current = stack.pop()!;
    if (current.exit) { active.delete(current.value as object); continue; }
    if (++nodes > 200_000 || current.depth > 64) throw new AnalysisError("INPUT_TOO_LARGE", "Diff input exceeds structural safety limits");
    if (current.value && typeof current.value === "object") {
      if (active.has(current.value)) throw new AnalysisError("INVALID_INPUT", "Diff input must contain a finite JSON tree");
      // Count repeated references as JSON occurrences, but reject ancestry cycles.
      active.add(current.value);
      stack.push({ ...current, exit: true });
      Object.values(current.value).forEach(child => stack.push({ value: child, depth: current.depth + 1 }));
    }
  }
  let bytes: number;
  try { bytes = Buffer.byteLength(JSON.stringify(value)); }
  catch { throw new AnalysisError("INVALID_INPUT", "Diff input must contain a finite JSON tree"); }
  if (bytes > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Diff input exceeds the 24 MiB limit");
}
