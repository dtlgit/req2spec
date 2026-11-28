import { z } from "zod";
import { AnalysisError } from "@req2spec/analysis-core";
import { contractSchema, contractStructureSchema, type Contract, type Field } from "@req2spec/schema";
import { checkBudget, digest, diffResultSchema, stable, type DiffResult } from "@req2spec/diff-engine";
import { atomicWrite, locked, projectFile, readState } from "./store.js";

const text = z.string().trim().min(1).max(4096);
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const reviewContextSchema = z.strictObject({
  frontend: contractStructureSchema, backend: contractStructureSchema.optional(),
  diff: diffResultSchema.optional(), stateDirectory: text.optional(),
});
type Context = z.infer<typeof reviewContextSchema>;
const patchSchema = z.strictObject({
  type: z.enum(["string", "int", "number", "boolean", "unknown"]).optional(),
  required: z.boolean().optional(), nullable: z.boolean().optional(), desc: text.optional(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
}).refine(patch => Object.keys(patch).length > 0, "Correction requires a nonempty patch");
const decisionSchema = z.discriminatedUnion("action", [
  z.strictObject({ id: hash, action: z.literal("confirm") }),
  z.strictObject({ id: hash, action: z.literal("reject") }),
  z.strictObject({ id: hash, action: z.literal("correct"), patch: patchSchema }),
]);
export const submitReviewSchema = reviewContextSchema.extend({
  baseline: hash, expectedRevision: hash,
  confirmed: z.literal(true), confirmedBy: text, reason: text,
  decisions: z.array(decisionSchema).min(1).max(500),
});
const recordSchema = z.strictObject({
  baseline: hash, decision: decisionSchema, confirmedBy: text, reason: text,
});
const storeSchema = z.strictObject({ reviewVersion: z.literal("0.1"), project: text, records: z.array(recordSchema).max(5000) });
type RecordEntry = z.infer<typeof recordSchema>;
export const reviewItemSchema = z.strictObject({
  id: hash, kind: z.enum(["field", "endpoint", "difference"]), side: z.enum(["frontend", "backend"]),
  pointer: text, label: text, reasons: z.array(text), evidence: z.json(),
  status: z.enum(["pending", "confirm", "reject", "correct"]),
  confirmedBy: text.optional(), reason: text.optional(),
});
export const reviewQueueSchema = z.strictObject({
  project: text, baseline: hash, revision: hash, pending: z.number().int().nonnegative(),
  staleDecisions: z.number().int().nonnegative(), items: z.array(reviewItemSchema),
});
type Item = z.infer<typeof reviewItemSchema>;

function validateContext(input: unknown) {
  checkBudget(input);
  const context = reviewContextSchema.parse(input);
  const frontend = contractSchema.parse(context.frontend);
  const backend = context.backend ? contractSchema.parse(context.backend) : undefined;
  if (frontend.meta.side !== "frontend" || backend && (backend.meta.side !== "backend" || backend.meta.project !== frontend.meta.project)) {
    throw new AnalysisError("INVALID_INPUT", "Review contracts must have matching project and frontend/backend sides");
  }
  if (context.diff && (!backend || context.diff.project !== frontend.meta.project ||
    context.diff.baseline.frontend !== digest(frontend) || context.diff.baseline.backend !== digest(backend))) {
    throw new AnalysisError("INVALID_INPUT", "Review diff does not describe these contract baselines");
  }
  return { ...context, frontend, ...(backend ? { backend } : {}) };
}
export function reviewBaseline(context: Context) {
  return digest({ frontend: context.frontend, backend: context.backend, diff: context.diff });
}
function candidates(context: Context): Item[] {
  const items: Item[] = [];
  const baseline = reviewBaseline(context);
  function add(kind: Item["kind"], side: Item["side"], pointer: string, label: string, reasons: string[], evidence: unknown) {
    items.push({ id: digest({ baseline, kind, side, pointer }), kind, side, pointer, label,
      reasons, evidence: evidence as Item["evidence"], status: "pending" });
  }
  for (const side of ["frontend", "backend"] as const) {
    const contract = context[side];
    if (!contract) continue;
    contract.endpoints.forEach((endpoint, index) => {
      const base = `/endpoints/${index}`;
      const label = `${endpoint.method} ${endpoint.path}`;
      const endpointQueued = endpoint.parseConfidence === "low" || endpoint.pathConfidence < 0.7 || endpoint.extensions?.["x-proposed"];
      // A field-level item must be a decision: parse ambiguity is one, business inference is not.
      // Inferred fields fold into their endpoint item instead of flooding the queue.
      const inferred: string[] = [];
      function visit(field: Field, pointer: string, labelPath: string) {
        const reasons = [];
        if (field.confidence < 0.7) reasons.push("LOW_CONFIDENCE_FIELD");
        if (field.parseConfidence === "low") reasons.push("LOW_PARSE_CONFIDENCE");
        // Declared fields are not decisions: the PRD table already names them, and a low parser
        // confidence is not a business question. Inferred fields fold into their candidate endpoint.
        // Observed Demo fields keep their own item, because a scalar correction needs a field target.
        const declared = field.extensions?.["x-prd-only"] === true;
        const derived = field.extensions?.["x-business-supplement"] === true;
        if (reasons.includes("LOW_PARSE_CONFIDENCE")) add("field", side, pointer, `${label} ${labelPath}`, reasons, field.evidence);
        else if (reasons.length && !declared) {
          if (derived && endpointQueued) inferred.push(labelPath);
          else add("field", side, pointer, `${label} ${labelPath}`, reasons, field.evidence);
        }
        if (field.type === "object") field.children.forEach((child, i) => visit(child, `${pointer}/children/${i}`, `${labelPath}.${child.name}`));
        if (field.type === "array") visit(field.items, `${pointer}/items`, `${labelPath}[]`);
        if (field.type === "union") field.variants.forEach((child, i) => visit(child, `${pointer}/variants/${i}`, `${labelPath}|${i}`));
      }
      for (const direction of ["request", "response"] as const) endpoint[direction].fields.forEach((field, i) =>
        visit(field, `${base}/${direction}/fields/${i}`, `${direction}:${field.location ?? ""}:${field.name}`));
      if (endpointQueued) add("endpoint", side, base, label,
        ["LOW_CONFIDENCE_ENDPOINT", ...(inferred.length ? [`LOW_CONFIDENCE_FIELDS×${inferred.length}`] : [])], endpoint.evidence);
    });
  }
  context.diff?.differences.forEach((item, index) => {
    if (item.needsHumanConfirm || item.type === "NAMING_MISMATCH") add("difference", "frontend", `/differences/${index}`,
      `${item.id} ${item.type}`, item.reviewReasons.length ? item.reviewReasons : ["MAPPING_REQUIRES_CONFIRMATION"], item);
  });
  return items;
}
async function load(context: Context) {
  const project = context.frontend.meta.project;
  const file = projectFile(context.stateDirectory ?? ".req2spec", project, "reviews");
  const raw = await readState(file);
  const data = raw === undefined ? { reviewVersion: "0.1" as const, project, records: [] } : storeSchema.parse(raw);
  if (data.project !== project) throw new AnalysisError("INVALID_INPUT", "Review store project mismatch");
  const keys = data.records.map(record => `${record.baseline}:${record.decision.id}`);
  if (new Set(keys).size !== keys.length) throw new AnalysisError("INVALID_INPUT", "Review store contains duplicate decisions");
  return { file, data, revision: digest(data) };
}
function queue(context: Context, data: Awaited<ReturnType<typeof load>>) {
  const baseline = reviewBaseline(context);
  const records = data.data.records.filter(record => record.baseline === baseline);
  const items = candidates(context).map(item => {
    const record = records.find(record => record.decision.id === item.id);
    return record ? { ...item, status: record.decision.action, confirmedBy: record.confirmedBy, reason: record.reason } : item;
  });
  return reviewQueueSchema.parse({ project: context.frontend.meta.project, baseline, revision: data.revision,
    pending: items.filter(item => item.status === "pending").length,
    staleDecisions: data.data.records.length - records.length, items });
}
export async function getReviewQueue(input: unknown) {
  const context = validateContext(input);
  return queue(context, await load(context));
}
function atPointer(contract: Contract, pointer: string) {
  let current: unknown = contract;
  for (const key of pointer.slice(1).split("/")) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) throw new AnalysisError("INVALID_INPUT", "Review pointer is stale");
    current = (current as Record<string, unknown>)[key];
  }
  return current as Field;
}
function apply(context: Context, records: RecordEntry[]) {
  const result = structuredClone(context);
  const baseline = reviewBaseline(context);
  const items = candidates(context);
  for (const record of records.filter(record => record.baseline === baseline)) {
    const item = items.find(item => item.id === record.decision.id);
    if (!item) throw new AnalysisError("INVALID_INPUT", "Review decision no longer describes a review candidate");
    if (item.kind === "difference") continue;
    const contract = result[item.side]!;
    const target = atPointer(contract, item.pointer);
    if (record.decision.action === "correct") {
      if (item.kind !== "field" || record.decision.patch.type && ["object", "array", "union"].includes(target.type)) {
        throw new AnalysisError("INVALID_INPUT", "Corrections only patch scalar field facts; container/endpoint changes require new sources");
      }
      Object.assign(target, record.decision.patch);
    }
    target.extensions = { ...target.extensions, "x-human-review": {
      baseline, action: record.decision.action, confirmedBy: record.confirmedBy, reason: record.reason,
    } };
  }
  const frontend = contractSchema.parse(result.frontend);
  const backend = result.backend ? contractSchema.parse(result.backend) : undefined;
  return { frontend, ...(backend ? { backend } : {}) };
}
export async function applyReviews(input: unknown) {
  const context = validateContext(input);
  const data = await load(context);
  return { ...apply(context, data.data.records), queue: queue(context, data) };
}
export async function submitReview(input: unknown) {
  checkBudget(input);
  const parsed = submitReviewSchema.parse(input);
  const { frontend, backend, diff, stateDirectory } = parsed;
  const context = validateContext({ frontend, ...(backend ? { backend } : {}), ...(diff ? { diff } : {}), ...(stateDirectory ? { stateDirectory } : {}) });
  if (parsed.baseline !== reviewBaseline(context)) throw new AnalysisError("INVALID_INPUT", "Review baseline changed; reload the queue");
  const first = await load(context);
  return locked(first.file, async () => {
    const current = await load(context);
    if (parsed.expectedRevision !== current.revision) throw new AnalysisError("INVALID_INPUT", "Review revision changed; reload the queue");
    const ids = new Set(candidates(context).map(item => item.id));
    if (new Set(parsed.decisions.map(decision => decision.id)).size !== parsed.decisions.length ||
      parsed.decisions.some(decision => !ids.has(decision.id))) throw new AnalysisError("INVALID_INPUT", "Unknown or duplicate review decision");
    const records = [...current.data.records];
    for (const decision of parsed.decisions) {
      const previous = records.find(record => record.baseline === parsed.baseline && record.decision.id === decision.id);
      if (previous && stable(previous.decision) !== stable(decision)) throw new AnalysisError("INVALID_INPUT", "Existing decision cannot be silently overwritten");
      if (!previous) records.push({ baseline: parsed.baseline, decision, confirmedBy: parsed.confirmedBy, reason: parsed.reason });
    }
    apply(context, records);
    const data = storeSchema.parse({ ...current.data, records });
    await atomicWrite(current.file, stable(data) + "\n");
    return queue(context, { ...current, data, revision: digest(data) });
  });
}
