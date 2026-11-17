import { z } from "zod";
import { AnalysisError } from "@req2spec/analysis-core";
import { checkBudget, compare, DIFF_TYPES, diffInputSchema, diffResultSchema, digest, stable, mappingDataSchema, type DiffResult } from "./models.js";
import { flatten, validatePair } from "./fields.js";
import { matchEndpoints, matchFields, namingConforms, semanticCandidates, validateEmbeddings } from "./match.js";
import { readMappings } from "./store.js";
import { Classifier } from "./classify.js";

export { diffInputSchema, diffResultSchema, confirmInputSchema, mappingResultSchema, mappingDataSchema, renderInputSchema } from "./models.js";
export type { DiffResult, DiffItem, Mapping, MappingData } from "./models.js";
export { confirmMapping, readMappings } from "./store.js";
export { renderDiffMd } from "./render.js";
export { checkBudget, digest, stable, mappingSchema } from "./models.js";
export { flatten } from "./fields.js";
export async function diffContracts(input: unknown): Promise<DiffResult> {
  checkBudget(input);
  const parsed = diffInputSchema.parse(input);
  const { frontend, backend } = validatePair(parsed.frontend, parsed.backend);
  if (parsed.embeddings) validateEmbeddings(parsed.embeddings, frontend, backend);
  const { data, revision } = await readMappings(frontend.meta.project, parsed.mappingDirectory);
  const notices: string[] = [];
  const namingActive = data.namingStyle && data.namingStyle !== "preserve" &&
    (backend.conventions.namingStyle === "preserve" || backend.conventions.namingStyle === data.namingStyle) &&
    backend.endpoints.every(endpoint => (["request", "response"] as const).every(direction =>
      flatten(endpoint, direction).every(node => namingConforms(node.field.name, data.namingStyle!))));
  if (data.namingStyle && !namingActive) notices.push("STALE_NAMING_STYLE: 后端实际字段不再符合已确认的命名约定；不抑制命名复核项。");
  const classifier = new Classifier(namingActive ? data : { ...data, namingStyle: undefined });
  const matches: DiffResult["matches"] = [];
  const candidates: DiffResult["semanticCandidates"] = [];
  const endpoints = matchEndpoints(frontend, backend, data, notices);
  for (const pair of endpoints.pairs) {
    classifier.endpointSemantics(pair);
    for (const direction of ["request", "response"] as const) {
      const fields = matchFields(pair, direction, data, notices);
      for (const match of fields.pairs) {
        let conversion = match.mapping?.conversion;
        if (match.mapping?.conversion) {
          const source = direction === "request" ? match.frontend : match.backend;
          const target = direction === "request" ? match.backend : match.frontend;
          if (source.field.type !== match.mapping.conversion.from || target.field.type !== match.mapping.conversion.to) {
            notices.push(`STALE_CONVERSION: ${pair.frontend.method} ${pair.frontend.path} ${direction}.${match.frontend.path}`);
            conversion = undefined;
            const { mapping: _mapping, ...withoutConversion } = match;
            classifier.compareField(pair, direction, withoutConversion);
          } else classifier.compareField(pair, direction, match);
        } else classifier.compareField(pair, direction, match);
        matches.push({ frontend: { method: pair.frontend.method, path: pair.frontend.path }, backend: { method: pair.backend.method, path: pair.backend.path },
          direction, frontendPath: match.frontend.path, backendPath: match.backend.path, tier: match.tier,
          ...(conversion ? { conversion } : {}) });
      }
      classifier.unmatched(pair.frontend, pair.backend, direction, fields.frontendOnly, fields.backendOnly, fields.staleFrontend);
      const suggestions = semanticCandidates(pair, direction, fields.frontendOnly, fields.backendOnly, parsed.embeddings);
      candidates.push(...suggestions);
      for (const candidate of suggestions) classifier.emit("NAMING_MISMATCH", "embeddingCandidate", candidate.frontendPath, candidate.backendPath,
        pair.frontend, pair.backend, direction, fields.frontendOnly.find(node => node.path === candidate.frontendPath),
        fields.backendOnly.find(node => node.path === candidate.backendPath), "semantic", ["EMBEDDING_IS_NOT_PROOF"]);
    }
  }
  for (const endpoint of endpoints.frontendOnly) {
    notices.push(`UNMATCHED_FRONTEND_ENDPOINT: ${endpoint.method} ${endpoint.path}`);
    classifier.emit("MISSING_IN_BACKEND", "endpoint", `${endpoint.method} ${endpoint.path}`, null, endpoint);
    for (const direction of ["request", "response"] as const) classifier.unmatched(endpoint, undefined, direction, flatten(endpoint, direction), []);
  }
  for (const endpoint of endpoints.backendOnly) {
    notices.push(`UNMATCHED_BACKEND_ENDPOINT: ${endpoint.method} ${endpoint.path}`);
    classifier.emit("EXTRA_IN_BACKEND", "endpoint", null, `${endpoint.method} ${endpoint.path}`, undefined, endpoint);
    for (const direction of ["request", "response"] as const) classifier.unmatched(undefined, endpoint, direction, [], flatten(endpoint, direction));
  }
  if (!frontend.extensions?.["x-global-conventions-proposed"]) {
    for (const property of ["envelope", "pagination", "auth", "timeFormat"] as const) {
      const value = frontend.conventions[property];
      if (value === "unspecified" || value === "待确认" || value === "待后端确认" || typeof value === "object" && !Object.keys(value).length) continue;
      if (stable(value) !== stable(backend.conventions[property])) classifier.emit("SEMANTIC_GAP", `conventions.${property}`,
        value, backend.conventions[property], undefined, undefined, undefined, undefined, undefined, "none", ["GLOBAL_CONVENTION"]);
    }
  } else notices.push("FRONTEND_CONVENTIONS_ARE_PROPOSALS: 未将未确认的全局建议当作后端缺陷。");
  if (!parsed.embeddings) notices.push("EMBEDDINGS_NOT_PROVIDED: 只执行确定性匹配；语义相似度未运行，不用词形相似度冒充 embedding。");
  if (data.entries.length) notices.push("MAPPINGS_ARE_PROJECT_SCOPED: 确认仅用于已登记的接口、方向与字段路径。");
  for (const question of [...frontend.openQuestions, ...backend.openQuestions]) notices.push(`SOURCE_OPEN_QUESTION: ${question}`);
  for (const contract of [frontend, backend]) for (const endpoint of contract.endpoints) {
    for (const question of endpoint.openQuestions) notices.push(`SOURCE_OPEN_QUESTION: ${contract.meta.side} ${endpoint.method} ${endpoint.path} ${question}`);
  }
  for (const endpoint of backend.endpoints) {
    if (["x-responses", "x-request-bodies"].some(key => {
      const variants = endpoint.extensions?.[key];
      return Array.isArray(variants) && variants.length > 1;
    })) notices.push(
      `PRIMARY_VIEW_ONLY: ${endpoint.method} ${endpoint.path} 使用规范化主请求/响应字段；备选状态及媒体保留在后端契约中，需确认实际调用选择。`);
  }
  const severityOrder = { P0: 0, P1: 1, P2: 2 };
  const differences = [...new Map(classifier.differences.map(item => [stable(item), item])).values()]
    .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || compare(stable(a), stable(b)))
    .map((item, index) => ({ id: `D-${String(index + 1).padStart(3, "0")}`, ...item }));
  const count = (severity: "P0" | "P1" | "P2", review: boolean) => differences.filter(item => item.severity === severity && item.needsHumanConfirm === review).length;
  const reviewRequired = differences.filter(item => item.needsHumanConfirm).length;
  const confirmedP0 = count("P0", false);
  const byType = Object.fromEntries(DIFF_TYPES.map(type => [type, differences.filter(item => item.type === type).length])) as DiffResult["summary"]["byType"];
  const result = diffResultSchema.parse({
    diffVersion: "0.1", project: frontend.meta.project,
    baseline: { frontend: digest(frontend), backend: digest(backend), mappingRevision: revision,
      frontendGeneratedAt: frontend.meta.generatedAt, backendGeneratedAt: backend.meta.generatedAt,
      ...(parsed.embeddings ? { embeddingHash: digest(parsed.embeddings), embeddingModel: parsed.embeddings.model } : {}) },
    summary: { total: differences.length, confirmedP0, confirmedP1: count("P1", false), confirmedP2: count("P2", false),
      reviewRequired, reviewP0: count("P0", true), byType,
      conclusion: confirmedP0 ? "blocked" : reviewRequired || notices.some(notice => /^(?:STALE|AMBIGUOUS|PRIMARY_VIEW_ONLY|SOURCE_OPEN_QUESTION)/.test(notice))
        ? "review-required" : "no-confirmed-blockers" },
    differences, matches: matches.sort((a, b) => compare(stable(a), stable(b))),
    semanticCandidates: candidates.sort((a, b) => compare(stable(a), stable(b))), notices: [...new Set(notices)].sort(compare),
  });
  if (Buffer.byteLength(JSON.stringify(result)) > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Diff output exceeds the 24 MiB limit");
  return result;
}
export function exportDiffJsonSchema() {
  return { ...z.toJSONSchema(diffResultSchema, { target: "draft-2020-12" }), $id: "urn:req2spec:diff:0.1", title: "Interface Diff v0.1" };
}
export function exportMappingJsonSchema() {
  return { ...z.toJSONSchema(mappingDataSchema, { target: "draft-2020-12" }), $id: "urn:req2spec:mapping:0.1", title: "Confirmed Mappings v0.1" };
}
