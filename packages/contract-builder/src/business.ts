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
export function locRange(loc: string) {
  // Accept the documented "L4-L7" form as well as the generated "L4-7" form.
  const match = /^L(\d+)(?:-L?(\d+))?$/i.exec(loc);
  return match ? [Number(match[1]), Number(match[2] ?? match[1])] as const : undefined;
}
export function containsEvidence(record: Evidence, evidence: Evidence) {
  // Image and api-doc evidence never prove text-line containment; image claims are checked per-record.
  if (record.type !== evidence.type || record.type === "api-doc" || record.type === "image"
    || evidence.type === "api-doc" || evidence.type === "image") return false;
  // PRD `file` is optional: an omitted name must not silently fall back to "prd.md" and reject the real source.
  if (record.file && evidence.file && record.file !== evidence.file) return false;
  const outer = locRange(record.loc), inner = locRange(evidence.loc);
  if (!outer || !inner || inner[0] > inner[1]) return false;
  // A retrieved range can span several records (sources[] chunks); the quote must still be verbatim inside it.
  const first = Math.max(outer[0], inner[0]), last = Math.min(outer[1], inner[1]);
  if (first > last) return false;
  const original = record.type === "prd" ? record.quote : record.snippet;
  const quote = evidence.type === "prd" ? evidence.quote : evidence.snippet;
  if (!quote || !original) return false;
  return original.split(/\r?\n/).slice(first - outer[0], last - outer[0] + 1).join("\n").includes(quote);
}

export function validateBusinessAnalysis(input: BusinessAnalysis | undefined, prd: PrdAnalysis, demo?: DemoAnalysis) {
  if (!input) return undefined;
  const analysis = businessAnalysisSchema.parse(input);
  if (analysis.prdHash !== prd.hash || analysis.demoHash !== demo?.hash) {
    const demoState = demo ? `, demoHash "${analysis.demoHash ?? "missing"}" vs current "${demo.hash}"` : "";
    throw new AnalysisError("INVALID_INPUT", `Business analysis source hashes are stale (prdHash "${analysis.prdHash}" vs current "${prd.hash}"${demoState}); reread the current PRD and Demo`);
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
  const optionPaths = new Set<string>();
  // Collect instead of throwing on the first problem: one round trip should expose every fixable issue.
  const problems: string[] = [];
  const report = (id: string, message: string, detail?: string) =>
    problems.push(`${message}${detail ? ` [${detail}]` : ""} (requirement "${id}")`);
  for (const requirement of analysis.requirements) {
    if (ids.has(requirement.id)) { report(requirement.id, `Duplicate business requirement ID "${requirement.id}"`); continue; }
    ids.add(requirement.id);
    if (requirement.disposition === "api" && !requirement.operation) {
      report(requirement.id, "API business requirements require an evidenced operation; otherwise use pending");
    }
    if (requirement.optionQuery) {
      const option = requirement.optionQuery;
      const quotes = requirement.evidence.map(evidence => evidence.type === "prd" ? evidence.quote
        : evidence.type === "demo" ? evidence.snippet ?? ""
        : evidence.type === "image" ? evidence.quote : "").join("\n");
      if (requirement.disposition !== "api" || requirement.operation !== "read") {
        report(requirement.id, "optionQuery models a request-free read; mark the requirement api/read");
      }
      if (requirement.fields.length) {
        report(requirement.id, "optionQuery already generates the response fields; remove fields to avoid a second, conflicting shape");
      }
      if ((requirement.dataNeeds ?? []).some(need => need.direction === "request")) {
        report(requirement.id, "optionQuery has no request parameters; move report-query request parameters to a separate requirement");
      }
      if ((requirement.dataNeeds ?? []).some(need => Boolean(need.sourceGap?.trim()))) {
        report(requirement.id, "optionQuery describes the option panel; move report-result source gaps to a separate requirement");
      }
      if (optionPaths.has(option.path)) {
        report(requirement.id, `optionQuery path "${option.path}" is declared by more than one requirement`);
      }
      optionPaths.add(option.path);
      for (const group of option.groups) {
        const uiGroup = prd.uiModel?.groups.find(item => item.label.trim() === group.label.trim());
        if (!uiGroup && !quotes.includes(group.label)) {
          report(requirement.id, `optionQuery group "${group.label}" does not occur in the current uiModel or quoted evidence`);
        }
        for (const optionValue of group.options) {
          const knownOption = uiGroup?.options.some(item => item.label.trim() === optionValue.label.trim())
            || quotes.includes(optionValue.label);
          if (!knownOption) {
            report(requirement.id, `optionQuery option "${optionValue.label}" under "${group.label}" does not occur in the current uiModel or quoted evidence`);
          }
        }
      }
      // A panel option query must return every visible choice group, not an arbitrary subset.
      for (const uiGroup of prd.uiModel?.groups.filter(item => item.control !== "text" && item.options.length) ?? []) {
        if (!option.groups.some(group => group.label.trim() === uiGroup.label.trim())) {
          report(requirement.id, `optionQuery is missing uiModel group "${uiGroup.label}"; a panel query must return every visible option group`);
        }
      }
    }
    if (requirement.disposition !== "api" && (requirement.fields.length || requirement.dataNeeds?.length)) {
      report(requirement.id, "Non-API requirements cannot inject contract fields",
        `${requirement.fields.length} field(s), ${requirement.dataNeeds?.length ?? 0} dataNeed(s)`);
      continue;
    }
    const apiTargets = requirement.targets.filter(key => !sourceTargets.some(item => item.key === key)
      && !(demo?.interactions ?? []).some(item => item.id === key));
    if (requirement.fields.length && apiTargets.length > 1) {
      report(requirement.id, "Supplemental fields need one unambiguous target",
        `${apiTargets.length} API targets: ${apiTargets.join(", ")}`);
    }
    const suppressing = requirement.disposition === "frontend-only" ? requirement.targets.filter(key =>
      (prd.needs ?? []).some(item => item.key === key) || prd.endpoints.some(item => item.key === key) || demo?.requests.some(item => item.key === key)
      || sourceTargets.some(target => target.key === key && (
        [...(prd.needs ?? []), ...prd.endpoints].some(item =>
          containsEvidence(item.evidence, target.evidence) || containsEvidence(target.evidence, item.evidence))
        || prd.sections.some(section => (section.needKey || section.endpointKey)
          && containsEvidence(section.evidence, target.evidence))))) : [];
    if (suppressing.length) {
      report(requirement.id, "Frontend-only interpretation cannot suppress an explicit API requirement or request",
        `targets backed by an API need/request/endpoint: ${suppressing.join(", ")}`);
    }
    const unknown = requirement.targets.filter(key => !keys.has(key));
    if (unknown.length) {
      report(requirement.id, `Unknown business requirement target ${unknown.map(key => `"${key}"`).join(", ")}`,
        "targets must be IDs returned by ingest_prd/ingest_demo (section/scenario id, need key, METHOD /path the source declares, Demo request/interaction id); a path you design yourself is not a target");
    }
    for (const key of requirement.targets) {
      const previous = dispositions.get(key);
      if (previous && previous !== requirement.disposition && (previous === "frontend-only" || requirement.disposition === "frontend-only")) {
        report(requirement.id, "Conflicting API/frontend-only classifications for the same target",
          `"${key}" already ${previous}, now ${requirement.disposition}`);
      }
      dispositions.set(key, requirement.disposition);
    }
    const uncoveredTargets = sourceTargets.filter(target => requirement.targets.includes(target.key)
      && !requirement.evidence.some(evidence => containsEvidence(target.evidence, evidence)));
    if (uncoveredTargets.length) {
      report(requirement.id, "Source targets must have evidence from their own referenced lines",
        uncoveredTargets.map(target => `"${target.key}" needs a quote from ${target.evidence.loc}${"file" in target.evidence && target.evidence.file ? ` in ${target.evidence.file}` : ""}`).join("; "));
    }
    const dataNeedIds = new Set<string>();
    for (const need of requirement.dataNeeds ?? []) {
      if (dataNeedIds.has(need.id)) report(requirement.id, `Duplicate UI data need ID "${need.id}"`);
      dataNeedIds.add(need.id);
    }
    for (const evidence of [...requirement.evidence, ...requirement.fields.map(field => field.evidence),
      ...(requirement.dataNeeds ?? []).map(need => need.evidence)]) {
      if (evidence.type === "image") { validateImageEvidence(evidence, prd); continue; }
      if (!records.some(record => containsEvidence(record, evidence))) {
        report(requirement.id, "Business evidence must quote the referenced lines of an ingested PRD section or Demo record",
          `${evidence.type} ${evidence.loc}${"file" in evidence && evidence.file ? ` in ${evidence.file}` : ""}`);
      }
    }
    for (const field of requirement.fields) {
      const quote = field.evidence.type === "prd" ? field.evidence.quote : field.evidence.type === "demo" ? field.evidence.snippet ?? ""
        : field.evidence.type === "image" ? field.evidence.quote : "";
      const path = field.path.join(".");
      if (field.design && !quote.includes(field.design.sourceLabel)) {
        report(requirement.id, "Proposed fields require a business sourceLabel in their quoted evidence",
          `path "${path}", sourceLabel "${field.design.sourceLabel}" not found in the quoted lines`);
      }
      const unquoted = field.design ? [] : field.path.filter(part => part !== "$item").filter(part =>
        !new RegExp(`(?:^|[^A-Za-z0-9_-])${part}(?:$|[^A-Za-z0-9_-])`).test(quote));
      if (unquoted.length) {
        report(requirement.id, "Observed field names must occur in evidence; proposed English names require design.sourceLabel and reason",
          `path "${path}" — not quoted: ${unquoted.join(", ")}`);
      }
      if (!(field.source === "prd" && field.evidence.type === "prd"
        || field.source.startsWith("demo-") && field.evidence.type === "demo") || field.usage.length) {
        report(requirement.id, "Supplemental fields require matching PRD/Demo evidence and no invented field usage",
          `path "${path}", source "${field.source}", evidence "${field.evidence.type}", usage ${field.usage.length}`);
      }
      field.confidence = Math.min(field.confidence, 0.65);
    }
  }
  if (problems.length) {
    const shown = problems.slice(0, 10);
    const text = `${shown.join("; ")}${problems.length > shown.length ? `; (+${problems.length - shown.length} more)` : ""}`;
    throw new AnalysisError("INVALID_INPUT", text.length > 2000 ? `${text.slice(0, 1_997)}...` : text);
  }
  return analysis;
}
