import path from "node:path";
import { z } from "zod";
import { AnalysisError } from "@req2spec/analysis-core";
import { checkBudget, digest, stable } from "@req2spec/diff-engine";
import { atomicWrite, locked, readState } from "@req2spec/workflow-core";
import { buildFieldAudit } from "@req2spec/contract-builder";

export const artifactRefSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const kindSchema = z.enum(["prd", "demo", "contract", "pipeline", "markdown", "review"]);
type Kind = z.infer<typeof kindSchema>;
const recordSchema = z.strictObject({
  version: z.literal("1"), kind: kindSchema, ref: artifactRefSchema, value: z.json(),
});

export class ArtifactStore {
  readonly directory: string;
  constructor(directory = process.env.MCP_ARTIFACT_DIRECTORY ?? ".req2spec/mcp-artifacts") {
    this.directory = path.resolve(directory);
  }
  async put(kind: Kind, value: unknown) {
    checkBudget(value);
    const data = z.json().parse(JSON.parse(JSON.stringify(value)));
    const ref = digest({ kind, value: data });
    const file = path.join(this.directory, `${ref.slice(7)}.json`);
    await locked(file, async () => {
      const previous = await readState(file);
      if (previous !== undefined) {
        const parsed = recordSchema.parse(previous);
        if (parsed.ref !== ref || digest({ kind: parsed.kind, value: parsed.value }) !== ref) {
          throw new AnalysisError("INVALID_INPUT", "Analysis artifact checksum mismatch");
        }
      } else await atomicWrite(file, stable({ version: "1", kind, ref, value: data }) + "\n");
    });
    return ref;
  }
  async get(ref: string, kinds?: Kind[]) {
    artifactRefSchema.parse(ref);
    const data = await readState(path.join(this.directory, `${ref.slice(7)}.json`));
    if (data === undefined) throw new AnalysisError("INPUT_NOT_FOUND", "Analysis reference not found; ingest again or reuse its MCP_ARTIFACT_DIRECTORY");
    const record = recordSchema.parse(data);
    if (record.ref !== ref || digest({ kind: record.kind, value: record.value }) !== ref) {
      throw new AnalysisError("INVALID_INPUT", "Analysis artifact checksum mismatch");
    }
    if (kinds && !kinds.includes(record.kind)) throw new AnalysisError("INVALID_INPUT", "Analysis reference has the wrong kind");
    return record;
  }
}

export const readAnalysisInputSchema = z.strictObject({
  ref: artifactRefSchema,
  view: z.enum(["digest", "sources", "sections", "scenarios", "needs", "fields", "interactions", "inventory", "endpoints", "field-audit", "quality", "coverage", "review", "document1"]),
  query: z.string().trim().min(1).max(512).optional().describe("Literal search: whitespace-separated terms must ALL match the same record. Not semantic search. Search narrows retrieval, never establishes coverage."),
  focus: z.string().min(1).max(4096).optional().describe("Exact file, section/scenario ID, inventory ID or endpoint ID. field-audit also accepts requirement ID. Endpoint detail includes complete nested request and response models."),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(256).max(12000).default(6000).describe("Maximum returned characters. Follow nextOffset until null to read the entire selected view."),
});
export const readAnalysisOutputSchema = z.strictObject({
  ref: artifactRefSchema, view: z.string(), matchedRecords: z.number().int().nonnegative(),
  totalChars: z.number().int().nonnegative(), offset: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(), complete: z.boolean(), text: z.string(),
});

type Row = { id: string; text: string; search?: string };
function rows(value: unknown, label: string, focus?: string): Row[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => {
    const data = item as Record<string, unknown>;
    const id = String(data.id ?? data.key ?? data.file ?? `${label}:${index}`);
    if (focus && id !== focus && !(["field-audit", "quality"].includes(label) && (data.endpointId === focus || data.requirementId === focus || data.subject === focus))) return [];
    return [{ id, text: JSON.stringify(item, null, 2) }];
  });
}
function sourceRows(data: Record<string, any>): Row[] {
  const sources = data.sourceDocuments?.map((item: any) => ({
    file: item.file, text: item.text, locations: item.locations,
  })) ?? data.sourceRecords?.map((item: any) => ({ file: item.file, text: item.snippet, loc: item.loc }))
    ?? data.sections?.map((item: any) => ({
      file: item.evidence.file ?? data.document, text: item.evidence.quote, loc: item.evidence.loc, sectionId: item.id,
      headingPath: item.headingPath,
    })) ?? [];
  // Images are registered metadata only; the transcript stays the sole quotable text.
  const result: Row[] = (data.imageSources ?? []).map((item: any) => ({
    id: String(item.ref), search: "image",
    text: JSON.stringify({
      kind: "image", file: item.file, imageRef: item.ref, format: item.format,
      width: item.width, height: item.height,
      transcript: item.transcript ? { chars: String(item.transcript.text).length } : "missing",
      note: "Registered image. Tools never recognize content; quote only from the bound transcript.",
    }, null, 2),
  }));
  for (const source of sources) {
    const lines = String(source.text ?? "").split(/\r?\n/);
    const base = Number(/^L(\d+)/.exec(source.loc ?? "")?.[1] ?? 1);
    for (let start = 0; start < lines.length; start += 40) {
      const end = Math.min(start + 40, lines.length);
      const loc = `L${base + start}-${base + end - 1}`;
      const locations = (source.locations ?? []).filter((item: any) => {
        const line = Number(/^L(\d+)/.exec(item.loc)?.[1]);
        return line >= base + start && line < base + end;
      });
      result.push({ id: source.file, search: lines.slice(start, end).join("\n"), text: JSON.stringify({
        file: source.file, loc, ...(source.sectionId ? { sectionId: source.sectionId, headingPath: source.headingPath } : {}),
        ...(locations.length ? { originalLocations: locations } : {}), text: lines.slice(start, end).join("\n"),
      }, null, 2) });
      if (end === lines.length) break;
    }
  }
  return result;
}

function preview(value: unknown, limit = 160) {
  const flat = String(value ?? "").replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}
function fieldNames(fields: unknown, prefix = ""): string[] {
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: any) => {
    const name = String(field?.name ?? "");
    if (!name) return [];
    const at = prefix ? `${prefix}.${name}` : name;
    if (field?.type === "object") return [at, ...fieldNames(field.children, at)];
    if (field?.type === "array") return [at, ...fieldNames([field.items], at)];
    return [at];
  });
}
function requirementDigest(data: Record<string, any>) {
  const fields = Array.isArray(data.fields) ? data.fields : [];
  const scopes = new Map<string, { scope: string; direction: string; count: number; paths: string[] }>();
  for (const field of fields) {
    const scope = String(field.scope ?? "");
    const entry = scopes.get(scope) ?? { scope, direction: String(field.direction ?? "unknown"), count: 0, paths: [] };
    entry.count++;
    if (entry.paths.length < 8) entry.paths.push((field.path ?? []).join("."));
    scopes.set(scope, entry);
  }
  const ui = data.uiModel;
  const sections = Array.isArray(data.sections) ? data.sections : [];
  // Small sources are quoted in full so one digest call can supply verbatim evidence.
  const verbatim = sections.reduce((sum: number, section: any) => sum + String(section.text ?? "").length, 0) <= 3000;
  return {
    kind: "requirements", hash: data.hash, document: data.document,
    sources: (data.sourceDocuments ?? []).map((item: any) => ({
      file: item.file, format: item.format, chars: String(item.text ?? "").length,
      ...(item.derivedFrom ? { derivedFrom: item.derivedFrom.imageRef } : {}),
    })),
    images: (data.imageSources ?? []).map((item: any) => ({
      file: item.file, imageRef: item.ref, width: item.width, height: item.height,
      transcript: item.transcript ? "bound" : "missing",
    })),
    ui: ui ? {
      shape: ui.shape, containers: ui.containers,
      groups: (ui.groups ?? []).map((group: any) => ({
        id: group.id, label: group.label, control: group.control, multiple: group.multiple,
        options: (group.options ?? []).map((option: any) => `${option.selected === true ? "[x]" : option.selected === false ? "[ ]" : "[?]"}${option.label}`),
        ...(group.optionCount ? { optionCount: group.optionCount } : {}),
        loc: group.evidence?.loc, ...(group.sectionId ? { sectionId: group.sectionId } : {}),
      })),
    } : { shape: "unknown", groups: [] },
    sections: sections.map((section: any) => ({
      id: section.id, category: section.category, heading: section.heading, loc: section.evidence?.loc,
      chars: String(section.text ?? "").length, preview: verbatim ? String(section.text ?? "") : preview(section.text),
      ...(section.endpointKey ? { endpointKey: section.endpointKey } : {}),
      ...(section.needKey ? { needKey: section.needKey } : {}),
    })),
    scenarios: (data.frontendScenarios ?? []).map((scenario: any) => ({
      id: scenario.id, page: scenario.page, loc: scenario.evidence?.loc, text: preview(scenario.description, 120),
    })),
    needs: (data.needs ?? []).map((need: any) => ({
      key: need.key, name: need.name, operation: need.operation, loc: need.evidence?.loc,
      ...(need.trigger ? { trigger: need.trigger } : {}), ...(need.context?.page ? { page: need.context.page } : {}),
    })),
    endpoints: (data.endpoints ?? []).map((endpoint: any) => ({ key: endpoint.key, method: endpoint.method, path: endpoint.path, loc: endpoint.evidence?.loc })),
    fields: { total: fields.length, byScope: [...scopes.values()] },
    unknowns: data.unknowns ?? [],
    verbatim,
    note: verbatim ? "来源较短，sections[].preview 已是逐字全文：可直接按 loc 引用，无需再读 sources。"
      : "结构骨架用于规划；引用证据时仍按 loc 从 sources/sections 逐字复制。",
  };
}
function contractDigest(frontend: any, data: Record<string, any>) {
  const contract = frontend ?? data;
  const quality = data.quality ?? contract.quality;
  const ui = contract?.extensions?.["x-ui-model"];
  return {
    kind: "contract", project: contract?.meta?.project, prdHash: contract?.meta?.prdHash, demoHash: contract?.meta?.demoHash,
    ui: ui ? {
      shape: ui.shape, containers: ui.containers,
      groups: (ui.groups ?? []).map((group: any) => ({
        label: group.label, control: group.control, mapped: group.mapped,
        request: group.requestFields ?? [], response: group.responseFields ?? [],
      })),
    } : undefined,
    endpoints: (contract?.endpoints ?? []).map((endpoint: any) => ({
      id: endpoint.id, name: endpoint.name, method: endpoint.method, path: endpoint.path,
      operation: endpoint.extensions?.["x-operation"], status: endpoint.extensions?.["x-requirement-status"],
      proposed: endpoint.extensions?.["x-proposed"] === true, prdOnly: endpoint.extensions?.["x-prd-only"] === true,
      purpose: endpoint.extensions?.["x-purpose"],
      requestFields: fieldNames(endpoint.request?.fields), responseFields: fieldNames(endpoint.response?.fields),
      openQuestions: (endpoint.openQuestions ?? []).slice(0, 4),
    })),
    quality: quality ? {
      status: quality.status, blocking: quality.summary?.blocking, warnings: quality.summary?.warnings,
      blockingIssues: (quality.issues ?? []).filter((issue: any) => issue.severity === "blocking")
        .slice(0, 20).map((issue: any) => ({ code: issue.code, subject: issue.subject, message: issue.message })),
    } : undefined,
    coverage: (data.coverage ?? contract.coverage)?.summary,
    fieldAudit: (data.fieldAudit ?? contract.fieldAudit)?.summary,
    inventory: (data.apiInventory ?? []).slice(0, 40).map((item: any) => ({
      id: item.id, name: item.name, status: item.requirementStatus,
      ...(item.operation ? { operation: item.operation } : {}), ...(item.path ? { path: item.path } : {}),
    })),
    note: "摘要用于一次判定边界与阻塞；细节仍按 focus 读取 endpoints / quality / field-audit。",
  };
}
type Selection = { text: string; matchedRecords: number };
const selections = new WeakMap<ArtifactStore, Map<string, Selection>>();
function remember(store: ArtifactStore, key: string, value: Selection) {
  const cache = selections.get(store) ?? new Map<string, Selection>();
  cache.delete(key);
  cache.set(key, value);
  // Bound retained UTF-16 text to 8 MiB per active store, even for large source sets.
  let chars = [...cache.values()].reduce((sum, item) => sum + item.text.length, 0);
  while (cache.size > 16 || chars > 4 * 1024 * 1024) {
    const first = cache.keys().next().value!;
    chars -= cache.get(first)!.text.length;
    cache.delete(first);
  }
  selections.set(store, cache);
}

export async function readAnalysis(store: ArtifactStore, input: unknown) {
  const parsed = readAnalysisInputSchema.parse(input);
  const record = await store.get(parsed.ref);
  const raw = (typeof record.value === "object" && record.value !== null ? record.value : {}) as Record<string, any>;
  const data = raw.analysis ?? raw;
  const resolve = async (ref: string | undefined, fallback: any) => ref ? (await store.get(ref)).value : fallback;
  const allowed: Record<Kind, string[]> = {
    prd: ["digest", "sources", "sections", "scenarios", "needs", "fields", "endpoints"],
    demo: ["digest", "sources", "fields", "interactions"], contract: ["digest", "inventory", "endpoints", "field-audit", "quality", "coverage"],
    review: ["review"],
    pipeline: ["digest", "inventory", "endpoints", "field-audit", "quality", "coverage", "review", "document1"],
    markdown: ["document1"],
  };
  if (!allowed[record.kind].includes(parsed.view)) {
    throw new AnalysisError("INVALID_INPUT", `View "${parsed.view}" is not supported by this analysis kind (${record.kind}); readable views: ${allowed[record.kind].join(", ")}${record.kind === "prd" ? "; inventory/quality belong to run_pipeline results" : ""}`);
  }
  const front = ["digest", "endpoints", "field-audit"].includes(parsed.view)
    ? await resolve(data.frontendRef, data.frontend ?? data) : undefined;
  const frontend = front?.contract ?? front;
  const documents: Record<string, any> = {};
  if (parsed.view === "document1") {
    documents[parsed.view] = await resolve(data[`${parsed.view}Ref`], data[parsed.view]);
  }
  // Every page still verifies the root and used dependency checksums before cache reuse.
  const key = JSON.stringify([parsed.ref, parsed.view, parsed.focus, parsed.query]);
  let selection = selections.get(store)?.get(key);
  if (!selection) {
    let selected: Row[];
    switch (parsed.view) {
      case "digest": selected = [{ id: "digest", text: JSON.stringify(record.kind === "prd" ? requirementDigest(data)
        : record.kind === "demo" ? {
          kind: "implementation", hash: data.hash,
          frameworks: (data.frameworks ?? []).map((item: any) => ({ name: item.name, supported: item.supported })),
          files: data.files ?? [],
          requests: (data.requests ?? []).map((item: any) => ({ key: item.key, loc: item.evidence?.loc })),
          interactions: (data.interactions ?? []).map((item: any) => ({ id: item.id, label: item.label, disposition: item.disposition, loc: item.evidence?.loc })),
          fields: (data.fields ?? []).length, unknowns: data.unknowns ?? [],
          note: "实现证据摘要；需求范围不受 Demo 限制。",
        } : contractDigest(frontend, data), null, 2) }]; break;
      case "sources": selected = sourceRows(data); break;
      case "sections": selected = rows(data.sections, "section", parsed.focus); break;
      case "scenarios": selected = rows(data.frontendScenarios, "scenario", parsed.focus); break;
      case "needs": selected = rows(data.needs, "need", parsed.focus); break;
      case "fields": selected = rows(data.fields, "field", parsed.focus); break;
      case "interactions": selected = rows(data.interactions, "interaction", parsed.focus); break;
      case "inventory": selected = rows(data.apiInventory, "inventory", parsed.focus); break;
      case "endpoints": selected = rows(frontend?.endpoints, "endpoint", parsed.focus); break;
      case "field-audit": selected = rows(frontend ? buildFieldAudit(frontend).items : [], "field-audit", parsed.focus); break;
      case "coverage": selected = rows(data.coverage?.items, "coverage", parsed.focus); break;
      case "quality": selected = rows(data.quality?.issues, "quality", parsed.focus); break;
      case "review": selected = rows((record.kind === "review" ? data : data.review)?.items, "review", parsed.focus); break;
      case "document1": selected = typeof documents.document1 === "string" ? [{ id: "document1", text: documents.document1 }]
        : record.kind === "markdown" ? [{ id: "document1", text: String(record.value) }] : []; break;
    }
    if (parsed.focus && ["sources", "document1"].includes(parsed.view)) selected = selected.filter(row => row.id === parsed.focus);
    const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
    if (parsed.query) {
      const terms = normalize(parsed.query).split(/\s+/);
      selected = selected.filter(row => terms.every(term => normalize(row.search ?? row.text).includes(term)))
        .sort((a, b) => Number(normalize(b.search ?? b.text).includes(normalize(parsed.query!)))
          - Number(normalize(a.search ?? a.text).includes(normalize(parsed.query!))));
    }
    selection = { text: selected.map(row => row.text).join("\n\n"), matchedRecords: selected.length };
    remember(store, key, selection);
  }
  const { text, matchedRecords } = selection;
  if (parsed.offset > text.length) throw new AnalysisError("INVALID_INPUT", "Read offset exceeds the selected view");
  let end = Math.min(parsed.offset + parsed.limit, text.length);
  // Avoid splitting a UTF-16 surrogate pair across retrieval pages.
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  // Records are joined by a blank line: end on that boundary so no record is split and re-read.
  const boundary = end < text.length ? text.indexOf("\n\n", end) : -1;
  if (boundary >= 0 && boundary + 2 - end <= parsed.limit) end = boundary + 2;
  return readAnalysisOutputSchema.parse({
    ref: parsed.ref, view: parsed.view, matchedRecords, totalChars: text.length, offset: parsed.offset,
    nextOffset: end < text.length ? end : null, complete: end === text.length,
    text: text.slice(parsed.offset, end),
  });
}
