import { AnalysisError, businessAnalysisSchema, type BusinessAnalysis, type DemoAnalysis, type PrdAnalysis } from "@req2spec/analysis-core";
import type { z } from "zod";
import { evidenceSchema } from "@req2spec/schema";
import { validateImageEvidence } from "./image-evidence.js";

type Evidence = z.infer<typeof evidenceSchema>;
export function businessScope(requirement: BusinessAnalysis["requirements"][number], prd: PrdAnalysis, demo?: DemoAnalysis) {
  const apiKeys = new Set([...(prd.needs ?? []).map(item => item.key), ...prd.endpoints.map(item => item.key),
    ...(demo?.requests ?? []).map(item => item.key)]);
  const direct = requirement.targets.find(key => apiKeys.has(key));
  if (direct) return direct;
  const targetEvidence = [...prd.sections.filter(section => requirement.targets.includes(section.id)),
    ...(prd.frontendScenarios ?? []).filter(scenario => requirement.targets.includes(scenario.id))].map(item => item.evidence);
  const linked = [...prd.sections.filter(section => requirement.targets.includes(section.id)
    || (prd.frontendScenarios ?? []).some(scenario => requirement.targets.includes(scenario.id)
      && containsEvidence(section.evidence, scenario.evidence)))
    .flatMap(section => [section.needKey, section.endpointKey]),
  ...(prd.needs ?? []).filter(need => targetEvidence.some(evidence =>
    containsEvidence(need.evidence, evidence) || containsEvidence(evidence, need.evidence))).map(need => need.key),
  ...prd.endpoints.filter(endpoint => targetEvidence.some(evidence =>
    containsEvidence(endpoint.evidence, evidence) || containsEvidence(evidence, endpoint.evidence))).map(endpoint => endpoint.key)]
    .filter((key): key is string => Boolean(key))
    .filter(key => {
      const operation = prd.needs?.find(need => need.key === key)?.operation
        ?? prd.endpoints.find(endpoint => endpoint.key === key)?.operation;
      return !operation || operation === requirement.operation;
    });
  const candidates = [...new Set(linked)];
  return candidates.length === 1 ? candidates[0]! : `business:${requirement.id}`;
}
function range(loc: string) {
  const match = /^L(\d+)(?:-(\d+))?$/.exec(loc);
  return match ? [Number(match[1]), Number(match[2] ?? match[1])] as const : undefined;
}
export function containsEvidence(record: Evidence, evidence: Evidence) {
  // Image and api-doc evidence never prove text-line containment; image claims are checked per-record.
  if (record.type !== evidence.type || record.type === "api-doc" || record.type === "image"
    || evidence.type === "api-doc" || evidence.type === "image") return false;
  if ((record.file ?? "prd.md") !== (evidence.file ?? "prd.md")) return false;
  const outer = range(record.loc), inner = range(evidence.loc);
  if (!outer || !inner || inner[0] > inner[1] || inner[0] < outer[0] || inner[1] > outer[1]) return false;
  const original = record.type === "prd" ? record.quote : record.snippet;
  const quote = evidence.type === "prd" ? evidence.quote : evidence.snippet;
  if (!quote || !original) return false;
  return original.split(/\r?\n/).slice(inner[0] - outer[0], inner[1] - outer[0] + 1).join("\n").includes(quote);
}

export function validateBusinessAnalysis(input: BusinessAnalysis | undefined, prd: PrdAnalysis, demo?: DemoAnalysis) {
  if (!input) return undefined;
  const analysis = businessAnalysisSchema.parse(input);
  if (analysis.prdHash !== prd.hash || analysis.demoHash !== demo?.hash) {
    throw new AnalysisError("INVALID_INPUT", "Business analysis source hashes are stale; reread the current PRD and Demo");
  }
  const records = [...prd.sections.map(item => item.evidence), ...(demo?.fields ?? []).map(item => item.evidence),
    ...(demo?.requests ?? []).map(item => item.evidence), ...(demo?.interactions ?? []).map(item => item.evidence),
    ...(demo?.routes ?? []).map(item => item.evidence), ...(demo?.sourceRecords ?? [])];
  const sourceTargets = [...prd.sections.map(item => ({ key: item.id, evidence: item.evidence })),
    ...(prd.frontendScenarios ?? []).map(item => ({ key: item.id, evidence: item.evidence }))];
  const keys = new Set([...sourceTargets.map(item => item.key), ...(prd.needs ?? []).map(item => item.key), ...prd.endpoints.map(item => item.key),
    ...(demo?.requests ?? []).map(item => item.key), ...(demo?.interactions ?? []).map(item => item.id)]);
  const ids = new Set<string>();
  const dispositions = new Map<string, string>();
  for (const requirement of analysis.requirements) {
    if (ids.has(requirement.id)) throw new AnalysisError("INVALID_INPUT", "Duplicate business requirement ID");
    ids.add(requirement.id);
    if (requirement.disposition === "api" && !requirement.operation) {
      throw new AnalysisError("INVALID_INPUT", "API business requirements require an evidenced operation; otherwise use pending");
    }
    if (requirement.disposition !== "api" && (requirement.fields.length || requirement.dataNeeds?.length)) {
      throw new AnalysisError("INVALID_INPUT", "Non-API requirements cannot inject contract fields");
    }
    const apiTargets = requirement.targets.filter(key => !sourceTargets.some(item => item.key === key)
      && !(demo?.interactions ?? []).some(item => item.id === key));
    if (requirement.fields.length && apiTargets.length > 1) {
      throw new AnalysisError("INVALID_INPUT", "Supplemental fields need one unambiguous target");
    }
    if (requirement.disposition === "frontend-only" && requirement.targets.some(key =>
      (prd.needs ?? []).some(item => item.key === key) || prd.endpoints.some(item => item.key === key) || demo?.requests.some(item => item.key === key)
      || sourceTargets.some(target => target.key === key && (
        [...(prd.needs ?? []), ...prd.endpoints].some(item =>
          containsEvidence(item.evidence, target.evidence) || containsEvidence(target.evidence, item.evidence))
        || prd.sections.some(section => (section.needKey || section.endpointKey)
          && containsEvidence(section.evidence, target.evidence)))))) {
      throw new AnalysisError("INVALID_INPUT", "Frontend-only interpretation cannot suppress an explicit API requirement or request");
    }
    if (requirement.targets.some(key => !keys.has(key))) throw new AnalysisError("INVALID_INPUT", "Unknown business requirement target");
    for (const key of requirement.targets) {
      const previous = dispositions.get(key);
      if (previous && previous !== requirement.disposition && (previous === "frontend-only" || requirement.disposition === "frontend-only")) {
        throw new AnalysisError("INVALID_INPUT", "Conflicting API/frontend-only classifications for the same target");
      }
      dispositions.set(key, requirement.disposition);
    }
    if (sourceTargets.some(target => requirement.targets.includes(target.key)
      && !requirement.evidence.some(evidence => containsEvidence(target.evidence, evidence)))) {
      throw new AnalysisError("INVALID_INPUT", "Source targets must have evidence from their own referenced lines");
    }
    const dataNeedIds = new Set<string>();
    for (const need of requirement.dataNeeds ?? []) {
      if (dataNeedIds.has(need.id)) throw new AnalysisError("INVALID_INPUT", "Duplicate UI data need ID");
      dataNeedIds.add(need.id);
    }
    for (const evidence of [...requirement.evidence, ...requirement.fields.map(field => field.evidence),
      ...(requirement.dataNeeds ?? []).map(need => need.evidence)]) {
      if (evidence.type === "image") { validateImageEvidence(evidence, prd); continue; }
      if (!records.some(record => containsEvidence(record, evidence))) {
        throw new AnalysisError("INVALID_INPUT", "Business evidence must quote the referenced lines of an ingested PRD section or Demo record");
      }
    }
    for (const field of requirement.fields) {
      const quote = field.evidence.type === "prd" ? field.evidence.quote : field.evidence.type === "demo" ? field.evidence.snippet ?? ""
        : field.evidence.type === "image" ? field.evidence.quote : "";
      if (field.design && !quote.includes(field.design.sourceLabel)) {
        throw new AnalysisError("INVALID_INPUT", "Proposed fields require a business sourceLabel in their quoted evidence");
      }
      if (!field.design && field.path.filter(part => part !== "$item").some(part =>
        !new RegExp(`(?:^|[^A-Za-z0-9_-])${part}(?:$|[^A-Za-z0-9_-])`).test(quote))) {
        throw new AnalysisError("INVALID_INPUT", "Observed field names must occur in evidence; proposed English names require design.sourceLabel and reason");
      }
      if (!(field.source === "prd" && field.evidence.type === "prd"
        || field.source.startsWith("demo-") && field.evidence.type === "demo") || field.usage.length) {
        throw new AnalysisError("INVALID_INPUT", "Supplemental fields require matching PRD/Demo evidence and no invented field usage");
      }
      field.confidence = Math.min(field.confidence, 0.65);
    }
  }
  return analysis;
}
