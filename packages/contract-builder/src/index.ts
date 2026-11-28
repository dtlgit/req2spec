import path from "node:path";
import { z } from "zod";
import { contractSchema, contractStructureSchema, type Contract, type Field } from "@req2spec/schema";
import {
  AnalysisError, businessAnalysisSchema, demoAnalysisSchema, inferOperation, interactionSchema, operationLabels, prdAnalysisSchema, requestFormatSchema, unique,
  type BusinessAnalysis, type BusinessField, type Observation, type Operation, type PrdAnalysis, type RequestFormat, type RequestHint,
} from "@req2spec/analysis-core";
import { businessScope, validateBusinessAnalysis } from "./business.js";
import { apiInventorySchema, buildCoverage, coverageSchema } from "./coverage.js";
import { buildFieldAudit } from "./field-audit.js";
import { analysisQualitySchema } from "./quality.js";
export { buildCoverage, coverageSchema, apiInventorySchema } from "./coverage.js";
export { buildFieldAudit, fieldAuditSchema } from "./field-audit.js";
export { buildAnalysisQuality, analysisQualitySchema } from "./quality.js";
export { buildImageAudit, validateImageEvidence } from "./image-evidence.js";

// Bump when contract building or markdown rendering changes, so cached documents cannot be reused.
export const CONTRACT_BUILDER_VERSION = "builder-4";
export const buildInputSchema = z.strictObject({
  project: z.string().trim().min(1),
  prd: prdAnalysisSchema,
  demo: demoAnalysisSchema.optional(),
  businessAnalysis: businessAnalysisSchema.optional(),
  conventions: contractStructureSchema.shape.conventions.optional(),
  generatedAt: z.iso.datetime({ offset: true }).optional(),
});
export type BuildInput = z.infer<typeof buildInputSchema>;
const defaults: Contract["conventions"] = {
  namingStyle: "snake_case", envelope: {},
  pagination: { page: "int", page_size: "int", total: "int", list: "array" },
  auth: "待确认", timeFormat: "待确认",
};
const priority: Record<string, number> = { "prd": 6, "demo-type": 5, "demo-mock": 3, "demo-binding": 2, "convention": 1 };
const roleLabels = { submit: "提交输入", display: "展示", filter: "查询筛选", pagination: "分页", state: "状态判断", auth: "鉴权" };

export function normalizeName(name: string, style: Contract["conventions"]["namingStyle"]) {
  if (name.startsWith("$") || style === "preserve") return name;
  const words = name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .split(/[_-]+/).filter(Boolean).map(word => word.toLowerCase());
  if (style === "snake_case") return words.join("_");
  if (style === "kebab-case") return words.join("-");
  return words.map((word, index) => index > 0 || style === "PascalCase" ? word[0]!.toUpperCase() + word.slice(1) : word).join("");
}
const canonical = (path: string[]) => path.map(name => normalizeName(name, "snake_case")).join(".");
const uniqueObjects = <T>(values: T[]) => [...new Map(values.map(value => [JSON.stringify(value), value])).values()];

// One envelope shape for every endpoint that opts into the unified convention.
function wrapResponseFields(fields: Field[], declaration: Record<string, string>, evidence: Observation["evidence"]): Field[] {
  const dataKey = "data" in declaration ? "data" : Object.keys(declaration).find(key => declaration[key] === "object") ?? "data";
  const envelope = (name: string, type: Field["type"], children?: Field[]): Field => ({
    name, type, required: true, nullable: false, enum: [], desc: name === dataKey ? "业务数据" : `统一响应字段 ${name}`,
    ...(type === "object" ? { children: children ?? [] } : {}),
    ...(type === "int" || type === "number" ? { example: 0 } : type === "boolean" ? { example: true }
      : type === "string" ? { example: name === "code" ? "0" : "success" } : {}),
    role: "display", usedAt: [], source: "convention", evidence, confidence: 0.65,
    extensions: { "x-unified-envelope": true },
  } as Field);
  return [
    ...Object.entries(declaration).filter(([name]) => name !== dataKey)
      .map(([name, type]) => envelope(name, type as Field["type"])),
    envelope(dataKey, "object", fields),
  ];
}

type OptionQuery = NonNullable<NonNullable<BusinessAnalysis["requirements"][number]["optionQuery"]>>;
type Need = NonNullable<PrdAnalysis["needs"]>[number] & { optionQuery?: OptionQuery; optionRequirementId?: string };
interface Group {
  hint: RequestHint;
  proposed: boolean;
  observations: Observation[];
  assumptions: string[];
  questions: string[];
  formats: RequestFormat[];
  need?: Need;
  sourceKeys: string[];
  prdOnly?: boolean;
}

export function buildContract(input: BuildInput): Contract {
  const parsed = buildInputSchema.parse(input);
  const { prd } = parsed;
  const demo = parsed.demo ?? { requests: [], fields: [], components: [], interactions: [], unknowns: [] };
  const business = validateBusinessAnalysis(parsed.businessAnalysis, prd, parsed.demo);
  const conventions = parsed.conventions ?? defaults;
  const questions = [...prd.unknowns, ...demo.unknowns];
  const groups = new Map<string, Group>();
  const matchedPrd = new Set<Observation>();
  // Unconfirmed requiredness is one unresolved fact per endpoint, not one line of noise per field.
  const unresolvedRequired = new Map<Group, Set<string>>();
  const interactionIds = new Set([...(demo.interactions ?? []).map(item => item.id),
    ...prd.sections.map(item => item.id), ...(prd.frontendScenarios ?? []).map(item => item.id)]);
  const optionQueries = new Map<string, { query: OptionQuery; requirementId: string }>();
  for (const requirement of business?.requirements ?? []) {
    if (!requirement.optionQuery) continue;
    optionQueries.set(`business:${requirement.id}`, { query: requirement.optionQuery, requirementId: requirement.id });
    const scope = businessScope(requirement, prd, parsed.demo);
    if (scope !== `business:${requirement.id}`) {
      optionQueries.set(scope, { query: requirement.optionQuery, requirementId: requirement.id });
    }
  }
  const needs: Need[] = [...(prd.needs ?? []).map(need => {
    const found = optionQueries.get(need.key);
    return found ? { ...need, optionQuery: found.query, optionRequirementId: found.requirementId } : need;
  }), ...(business?.requirements ?? []).filter(item => item.disposition === "api"
    && businessScope(item, prd, parsed.demo) === `business:${item.id}` &&
    (!item.targets.length || item.targets.every(key => interactionIds.has(key))))
    .map(item => ({ key: `business:${item.id}`, name: item.name, operation: item.operation!, evidence: item.evidence[0]!,
      ...(item.optionQuery ? { optionQuery: item.optionQuery, optionRequirementId: item.id } : {}),
      ...(item.frontend ? { context: { page: item.frontend.page, label: item.name }, trigger: item.frontend.trigger } : {}) }))];
  const prdFields: BusinessField[] = [...prd.fields, ...(business?.requirements ?? []).filter(item => item.disposition === "api")
    .flatMap(item => item.fields.map(field => ({ ...field, scope: businessScope(item, prd, parsed.demo) })))];
  const fieldsByScope = new Map<string, BusinessField[]>();
  for (const field of prdFields) {
    const scoped = fieldsByScope.get(field.scope) ?? [];
    scoped.push(field);
    fieldsByScope.set(field.scope, scoped);
  }
  const needKeys = new Set(needs.map(need => need.key));
  const paths = new WeakMap<Observation, string>();
  const fieldPath = (field: Observation) => {
    let found = paths.get(field);
    if (found === undefined) { found = canonical(field.path); paths.set(field, found); }
    return found;
  };
  const origins = new Map<Observation, string[]>();
  const designs = new Map<string, NonNullable<BusinessField["design"]>>();
  for (const [index, field] of prdFields.entries()) {
    if ("design" in field && field.design) designs.set(`prd-field:${index}`, field.design);
  }
  const prdOrigin = (field: Observation) => `prd-field:${prdFields.indexOf(field)}`;
  function observe(target: Group, field: Observation, keys: string[]) {
    target.observations.push(field);
    origins.set(field, keys);
  }
  function matches(field: Observation, original: Observation) {
    const left = fieldPath(field);
    const right = fieldPath(original);
    return left === right || needKeys.has(field.scope)
      && (right.endsWith(`.${left}`) || left === canonical([original.scope, ...original.path]));
  }
  function needFor(original: Observation) {
    const direction = original.direction === "request" ? "request" : "response";
    const operation = original.context?.operation ?? (direction === "response" ? "read" : undefined);
    const eligible = needs.filter(need => !operation || operation === need.operation);
    const candidates = eligible.filter(need => (fieldsByScope.get(need.key) ?? []).some(field =>
      (field.direction === "unknown" || field.direction === direction)
      && (matches(field, original) || ["array", "object"].includes(original.type)
        && fieldPath(field).startsWith(`${fieldPath(original)}.`))));
    if (candidates.length === 1) return candidates[0];
    const label = original.context?.label;
    const byLabel = (candidates.length ? candidates : eligible).filter(need =>
      Boolean(label && label.length >= 2 && need.name.includes(label)));
    if (byLabel.length === 1) return byLabel[0];
    const container = original.context?.container;
    const byContainer = (candidates.length ? candidates : eligible).filter(need => container === need.name);
    if (byContainer.length === 1) return byContainer[0];
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  function proposal(original: Observation, direction: "request" | "response", need: Group["need"], sharedNeed = true) {
    const file = original.usage[0]!.component;
    const operation = need?.operation ?? original.context?.operation ?? (direction === "response" ? "read" : undefined);
    const outputScope = (field: Observation) => field.context?.control === "选择框" ? `options:${field.scope}`
      : `${field.context?.boundary ?? ""}:${field.scope}`;
    let scope = need?.key ?? (direction === "response" && (!operation || operation === "read") ? outputScope(original)
      : original.context?.boundary ?? original.scope);
    if (!need && direction === "request" && operation === "read") {
      const outputs = demo.fields.filter(field => field.usage[0]?.component === file && field.direction !== "request"
        && field.context?.control !== "选择框" && (!original.context?.boundary || field.context?.boundary === original.context.boundary
          || original.context?.page && original.context.page === field.context?.page));
      const scopes = unique(outputs.map(outputScope));
      if (scopes.length === 1) scope = scopes[0]!;
    }
    const stem = file.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9/_-]/g, "_");
    // A semantic API boundary spans components; ambiguous explicit calls remain separate.
    const route = need?.optionQuery?.path ?? (need && sharedNeed ? `/__proposal/prd/${encodeURIComponent(need.key)}`
      : `/__proposal/${stem}/${operation ?? "submit"}/${encodeURIComponent(scope)}`);
    const method = need?.optionQuery?.method ?? (operation === "read" ? "GET" : operation === "delete" ? "DELETE" : operation === "update" ? "PATCH" : "POST");
    const label = original.context?.label ?? original.context?.container;
    const name = need?.optionQuery?.name ?? need?.name ?? (operation === "read" && direction === "response" && original.context?.control === "选择框"
      ? `查询${label ?? original.scope}筛选项`
      : `${operation ? operationLabels[operation] : "提交"}${label ?? original.usage[0]!.screen}${operation === "read" ? "数据" : ""}（业务名称待确认）`);
    const target = group({ key: `${method} ${route}`, name, method, path: route, file,
      screen: original.usage[0]!.screen, inputScopes: [], responseScopes: [], evidence: need?.evidence ?? original.evidence,
      ...(operation ? { operation } : {}) }, true);
    if (need) target.need = need;
    target.assumptions.push(need?.optionQuery
      ? `按业务需求“${need.name}”整理无请求参数的选项查询；路径与字段名为候选，需后端确认。`
      : `按${need ? ` PRD 业务需求“${need.name}”` : "前端控件用途"}整理接口；路径 ${route} 仅为占位提案，需后端确认。`);
    return target;
  }
  function group(hint: RequestHint, proposed = false) {
    let found = groups.get(hint.key);
    if (!found) {
      found = { hint, proposed, observations: [], assumptions: [], questions: [], formats: [], sourceKeys: [hint.key] };
      groups.set(hint.key, found);
    }
    if (hint.requestFormat && !found.formats.some(format => JSON.stringify(format) === JSON.stringify(hint.requestFormat))) {
      found.formats.push(hint.requestFormat);
    }
    return found;
  }
  // Request hints alone do not establish a complete backend contract.
  for (const hint of demo.requests) {
    const target = group(hint);
    if (!demo.components.some(component => component.file === hint.file)) {
      target.questions.push(`${hint.file} 请求 ${hint.key} 尚未关联到受支持页面，使用位置仅定位请求声明。`);
    }
  }
  const excludedInteractions = new Set((business?.requirements ?? []).filter(item => item.disposition === "frontend-only").flatMap(item => item.targets));
  for (const [fieldIndex, original] of demo.fields.entries()) {
    if (!original.usage.length) {
      questions.push(`${original.scope}.${original.path.join(".")} 缺少前端使用位置，未进入 fields。`);
      continue;
    }
    const file = original.usage[0]!.component;
    const candidates = demo.requests.filter(hint => hint.file === file &&
      ((original.direction === "request" ? hint.inputScopes : hint.responseScopes).includes(original.scope)
        || original.direction === "request" && hint.inputBindings?.some(binding => binding.scope === original.scope &&
          canonical(binding.path) === canonical(original.path))));
    let target: Group;
    const direction = original.direction === "request" ? "request" : "response";
    const need = needFor(original);
    if (candidates.length === 1) { target = group(candidates[0]!); if (need) target.need = need; }
    else {
      const fileRequests = demo.requests.filter(hint => hint.file === file);
      // A lone explicit call may anchor display bindings only as a stated assumption.
      if (!need && candidates.length === 0 && fileRequests.length === 1 && direction === "response"
        && (original.context?.control !== "选择框" || fileRequests[0]!.method === "GET")) {
        target = group(fileRequests[0]!);
        target.assumptions.push(`将 ${file} 的 ${original.scope} 展示字段暂归入唯一请求 ${target.hint.key}；mock/本地状态不证明后端返回结构。`);
      } else {
        target = proposal(original, direction, need, candidates.length === 0 && fileRequests.length === 0);
        if (candidates.length > 1 || fileRequests.length > 1) target.questions.push(`${original.scope}.${original.path.join(".")} 对应多个请求，需确认接口归属。`);
      }
    }
    let observation = { ...original, direction };
    if (direction === "request" && candidates.length === 1) {
      const location = candidates[0]!.inputBindings?.find(binding => binding.scope === original.scope
        && (!binding.path.length || canonical(binding.path) === canonical(original.path)))?.location;
      if (location) observation.location = location;
    }
    if (direction === "request" && target.hint.method === "GET" && observation.role === "submit") observation.role = "filter";
    const semantic = prdFields.filter(field =>
      matches(field, original) &&
      (field.direction === "unknown" || field.direction === direction) &&
      (field.scope === target.hint.key || field.scope === target.need?.key
        || !prd.endpoints.some(endpoint => endpoint.key === field.scope) && !needs.some(need => need.key === field.scope)));
    if (semantic.length === 1) {
      const field = semantic[0]!;
      matchedPrd.add(field);
      const preferPrd = field.type !== "unknown";
      observation = { ...observation, desc: field.desc,
        ...(field.example === undefined || field.type !== observation.type && !preferPrd ? {} : { example: field.example }),
        ...(preferPrd ? { type: field.type, source: field.source, confidence: field.confidence, evidence: field.evidence,
          enum: field.enum, required: field.required ?? original.required, nullable: field.nullable } : {}),
        ...(direction === "request" && field.location ? { location: field.location } : {}) };
      if (field.scope === target.need?.key && fieldPath(field) === canonical([original.scope, ...original.path])) {
        observation.path = field.path;
        target.assumptions.push(`按需求将本地 ${original.scope}.${original.path.join(".")} 整理为 ${field.path.join(".")}；接口层级仍需后端确认。`);
      }
      if (field.type !== "unknown" && original.type !== "unknown" && field.type !== original.type) {
        if (field.example === undefined) delete observation.example;
        target.questions.push(`${original.path.join(".")} 的需求类型 ${field.type} 与 Demo 类型 ${original.type} 不一致，按需求建模；实现差异待核对。`);
      }
      if (original.source === "demo-type" && field.required !== null && field.required !== original.required) {
        observation.required = field.required;
        target.questions.push(`${original.path.join(".")} 的 PRD 必填性与 TS 可选性不一致，前端需求沿用 PRD，Demo 实现需核对。`);
      }
    } else if (semantic.length > 1) target.questions.push(`${original.path.join(".")} 匹配多个 PRD 字段说明，未自动选择业务语义。`);
    if (!observation.desc && original.context?.label) observation.desc = original.context.label;
    if (!observation.desc) {
      observation.desc = `${roleLabels[observation.role]}字段 ${original.path.join(".")}（业务含义待 PRD 确认）`;
      target.questions.push(`${original.path.join(".")} 缺少明确 PRD 业务说明。`);
    }
    observe(target, observation as Observation, [`demo-field:${fieldIndex}`, ...(semantic.length === 1 ? [prdOrigin(semantic[0]!)] : [])]);
    if (need) target.sourceKeys.push(need.key);
  }
  function interactionNeeds(interaction: NonNullable<typeof demo.interactions>[number]) {
    const pages = unique([interaction.screen, ...demo.fields.filter(field => field.usage.some(item => item.component === interaction.file))
      .map(field => field.context?.page).filter((page): page is string => Boolean(page))]);
    const eligible = needs.filter(need => need.operation === interaction.operation || need.context?.label === interaction.label);
    const scoped = eligible.filter(need => need.context?.page && pages.some(page => page === need.context?.page));
    const matches = (scoped.length ? scoped : eligible).filter(need => need.context?.label === interaction.label ||
      need.name === interaction.label || need.name.includes(interaction.label) && interaction.label.length >= 2);
    return matches;
  }
  for (const interaction of demo.interactions ?? []) {
    if (interaction.disposition === "frontend-only" || excludedInteractions.has(interaction.id)) continue;
    const reached = [...groups.values()].filter(target => interaction.requestKeys?.includes(target.hint.key));
    if (reached.length) {
      for (const target of reached) {
        target.sourceKeys.push(interaction.id);
        const matches = interactionNeeds(interaction).filter(need => !target.hint.operation || need.operation === target.hint.operation);
        if (!target.need && reached.length === 1 && matches.length === 1) {
          target.need = matches[0]!;
          target.sourceKeys.push(matches[0]!.key);
        }
      }
      continue;
    }
    const candidates = [...groups.values()].filter(target => target.hint.file === interaction.file &&
      (target.need?.name === interaction.label || target.hint.name === interaction.label ||
        target.need && target.need.operation === interaction.operation && interaction.label.includes(target.need.name)));
    if (candidates.length === 1 && !interaction.requestKeys?.length) candidates[0]!.sourceKeys.push(interaction.id);
  }
  for (const requirement of business?.requirements ?? []) {
    if (requirement.disposition !== "api" || !requirement.targets.length) continue;
    const scope = businessScope(requirement, prd, parsed.demo);
    const targets = [...groups.values()].filter(target => target.hint.key === scope || target.need?.key === scope
      || requirement.targets.some(key => target.sourceKeys.includes(key) || target.need?.key === key));
    if (targets.length === 1) targets[0]!.sourceKeys.push(`business:${requirement.id}`, ...requirement.targets);
    else if (targets.length > 1) questions.push(`业务补充“${requirement.name}”关联多个接口，字段未自动归属。`);
  }
  // A configuration panel renders options supplied by the server: one request-free query,
  // not the report query that consumes the selected values.
  function optionObservations(query: OptionQuery, need: Need, usage: Observation["usage"]): Observation[] {
    const first = query.groups[0]!;
    const context = { page: need.context?.page ?? need.context?.container ?? need.name, label: first.label,
      ...(need.context?.container ? { container: need.context.container } : {}) };
    const base = { scope: need.key, required: true, nullable: false, enum: [] as Observation["enum"],
      role: "display" as const, source: "convention" as const, evidence: need.evidence, confidence: 0.65, usage,
      direction: "response" as const, context };
    const root = query.responseContainer;
    const firstOption = first.options[0]!;
    const optionExample = { value: firstOption.value, label: firstOption.label, meta: { scope_code: first.scopeCode } };
    const listExample = query.groups.map(group => ({
      query_name: group.label, resource_type: query.resourceType,
      options: group.options.map(option => ({ value: option.value, label: option.label, meta: { scope_code: group.scopeCode } })),
      has_more: group.hasMore,
    }));
    const prefix = query.envelope ? ["data"] : [];
    const at = (...segments: string[]) => [...prefix, ...segments];
    const business: Observation[] = [
      { ...base, path: at(root), type: "array", desc: "选项分组列表", example: listExample.slice(0, 1) },
      { ...base, path: at(root, "$item"), type: "object", desc: "单个选项分组", example: listExample[0]! },
      { ...base, path: at(root, "$item", "query_name"), type: "string", desc: "分组名称", example: first.label },
      { ...base, path: at(root, "$item", "resource_type"), type: "string", desc: "资源类型", example: query.resourceType },
      { ...base, path: at(root, "$item", "options"), type: "array", desc: "分组下的可选项", example: first.options.map(option =>
        ({ value: option.value, label: option.label, meta: { scope_code: first.scopeCode } })) },
      { ...base, path: at(root, "$item", "options", "$item"), type: "object", desc: "单个选项", example: optionExample },
      { ...base, path: at(root, "$item", "options", "$item", "value"), type: "string", desc: "选项值", example: firstOption.value },
      { ...base, path: at(root, "$item", "options", "$item", "label"), type: "string", desc: "选项显示名", example: firstOption.label },
      { ...base, path: at(root, "$item", "options", "$item", "meta"), type: "object", desc: "选项元数据", example: optionExample.meta },
      { ...base, path: at(root, "$item", "options", "$item", "meta", "scope_code"), type: "string", desc: "口径编码", example: first.scopeCode },
      { ...base, path: at(root, "$item", "has_more"), type: "boolean", desc: "是否还有更多选项", example: first.hasMore },
    ];
    if (!query.envelope) return business;
    // The unified structure is one convention for every endpoint: code/message/data, with the same business shape under data.
    const envelopeContext = { ...context, boundary: "unified-envelope", label: "统一响应结构" };
    return [
      { ...base, context: envelopeContext, path: ["code"], type: "int", desc: "响应码，0 表示成功", example: 0 },
      { ...base, context: envelopeContext, path: ["message"], type: "string", desc: "响应消息", example: "success" },
      { ...base, context: envelopeContext, path: ["data"], type: "object", desc: "业务数据" },
      ...business,
    ];
  }
  const optionQueryTargets = new Set<string>();
  // PRD-required parameters can be needed before a demo has implemented the call.
  // Their usage is an interface location, never claimed to be an existing field access.
  for (const need of needs) {
    const targets = [...groups.values()].filter(target => target.need?.key === need.key);
    if (targets.length > 1) {
      questions.push(`PRD 需求“${need.name}”关联多个接口，接口边界需确认。`);
      continue;
    }
    const method = need.optionQuery?.method ?? (need.operation === "read" ? "GET" : need.operation === "delete" ? "DELETE" : need.operation === "update" ? "PATCH" : "POST");
    const route = need.optionQuery?.path ?? `/__proposal/prd/${encodeURIComponent(need.key)}`;
    const target = targets[0] ?? group({ key: `${method} ${route}`,
      name: need.optionQuery?.name ?? need.name, method, path: route, file: need.evidence.type === "demo" ? need.evidence.file : prd.document,
      screen: need.name, inputScopes: [], responseScopes: [], evidence: need.evidence, operation: need.operation }, true);
    target.need = need;
    target.sourceKeys.push(need.key);
    if (need.optionQuery && !optionQueryTargets.has(need.key)) {
      optionQueryTargets.add(need.key);
      const usage = uniqueObjects(target.observations.flatMap(field => field.usage));
      for (const field of optionObservations(need.optionQuery, need, usage)) {
        observe(target, field, [`option-query:${need.optionRequirementId ?? need.key}`]);
      }
      target.sourceKeys.push(`option-query:${need.optionRequirementId ?? need.key}`);
    }
    for (const requirement of business?.requirements ?? []) {
      if (requirement.disposition === "api" && businessScope(requirement, prd, parsed.demo) === need.key) {
        target.sourceKeys.push(`business:${requirement.id}`, ...requirement.targets);
      }
    }
    const supplement = business?.requirements.find(item => `business:${item.id}` === need.key);
    if (supplement) target.sourceKeys.push(...supplement.targets);
    if (!targets.length) {
      target.prdOnly = need.evidence.type === "prd";
      if (!need.optionQuery) target.questions.push(target.prdOnly ? parsed.demo ? "PRD 要求，Demo 未实现或未明确关联；接口边界及使用位置待确认。"
        : "需求依据形成的候选接口；接口路径与实现待后端确认。"
        : "业务补充识别的候选接口；请求边界及实现待确认。");
    }
    for (const field of (fieldsByScope.get(need.key) ?? []).filter(field => !matchedPrd.has(field))) {
      if (field.direction === "unknown") { target.questions.push(`PRD 字段 ${field.path.join(".")} 未明确是请求还是响应。`); continue; }
      const usage = uniqueObjects(target.observations.flatMap(field => field.usage));
      observe(target, { ...field, desc: field.desc || field.path.join("."), usage, usageInferred: true,
        confidence: Math.min(field.confidence, 0.65), ...(field.direction === "request" && need.operation === "read" ? { role: "filter" } : {}) }, [prdOrigin(field)]);
      matchedPrd.add(field);
      target.assumptions.push(parsed.demo
        ? `${field.path.join(".")} 来自业务依据，demo 尚未确认访问该字段；使用位置仅定位到接口控件，需前端确认实现。`
        : `${field.path.join(".")} 来自需求依据，表示界面需要回显或提交的数据。`);
    }
  }
  for (const endpoint of prd.endpoints) {
    const existing = groups.get(endpoint.key);
    const target = group(endpoint);
    if (!existing) {
      target.prdOnly = true;
      target.questions.push(parsed.demo ? "PRD 声明接口，Demo 未实现或未明确关联；发布状态待确认。"
        : "需求声明接口，未提供 Demo；实现及发布状态待确认。");
    }
  }
  for (const requirement of business?.requirements ?? []) {
    if (requirement.disposition !== "api" || !requirement.targets.length) continue;
    const targets = [...groups.values()].filter(target => requirement.targets.some(key => target.sourceKeys.includes(key)));
    if (targets.length === 1) targets[0]!.sourceKeys.push(`business:${requirement.id}`);
  }
  for (const field of prdFields.filter(field => !matchedPrd.has(field))) {
    const targets = [...groups.values()].filter(target => target.sourceKeys.includes(field.scope));
    if (targets.length !== 1 || field.direction === "unknown") {
      questions.push(`PRD ${field.scope}.${field.path.join(".")} 归属或请求/响应方向未明确，未添加字段；依据 ${field.evidence.loc}。`);
      continue;
    }
    const target = targets[0]!;
    const usage = uniqueObjects(target.observations.flatMap(item => item.usage));
    observe(target, { ...field, desc: field.desc || field.path.join("."), usage, usageInferred: true,
      confidence: Math.min(field.confidence, 0.65) }, [prdOrigin(field)]);
    matchedPrd.add(field);
  }

  function fieldsFor(observations: Observation[], target: Group, direction: "request" | "response"): Field[] {
    interface Tree { observation?: Observation; original?: string; children: Map<string, Tree>; usage: Observation["usage"]; origins: string[]; }
    const roots = new Map<string, Tree>();
    for (const field of observations) {
      let nodes = roots;
      for (let index = 0; index < field.path.length; index++) {
        const raw = field.path[index]!;
        const name = origins.get(field)?.some(key => designs.has(key)) ? raw : normalizeName(raw, conventions.namingStyle);
        const key = index === 0 && direction === "request" ? `${field.location ?? (target.hint.method === "GET" ? "query" : "body")}:${name}` : name;
        let node = nodes.get(key);
        if (!node) { node = { original: raw, children: new Map(), usage: [], origins: [] }; nodes.set(key, node); }
        if (node.original !== raw) {
          target.questions.push(`命名归一冲突：${node.original} 与 ${raw} → ${name}；保留先出现的字段，需人工映射。`);
          break;
        }
        node.usage = uniqueObjects([...node.usage, ...field.usage]);
        if (index === field.path.length - 1) {
          node.origins.push(...(origins.get(field) ?? []));
          if (!node.observation) node.observation = field;
          else if ((priority[field.source] ?? 0) > (priority[node.observation.source] ?? 0)) node.observation = {
            ...field, enum: field.enum.length ? field.enum : field.type === node.observation.type ? node.observation.enum : [],
          };
          else if (!node.observation.enum.length && field.enum.length && field.type === node.observation.type) node.observation.enum = field.enum;
          else if (node.observation.type !== field.type) target.questions.push(`${field.path.join(".")} 多处证据类型冲突，保留高优先级来源。`);
        }
        nodes = node.children;
      }
    }
    function convert(key: string, tree: Tree, at: string[], top: boolean): Field | undefined {
      const name = top && direction === "request" ? key.slice(key.indexOf(":") + 1) : key;
      function evidenceIn(node: Tree): Observation | undefined {
        return node.observation ?? [...node.children.values()].map(evidenceIn).find(Boolean);
      }
      const observation = evidenceIn(tree);
      if (!observation) {
        target.questions.push(`${[...at, name].join(".")} 容器缺少可追溯证据，未生成字段。`);
        return undefined;
      }
      const fieldPath = [...at, name];
      const hasItems = tree.children.has("$item");
      let type = observation.type;
      if (tree.children.size) {
        if (tree.observation && type !== "unknown" && type !== (hasItems ? "array" : "object")) target.questions.push(`${fieldPath.join(".")} 源码类型与实际嵌套访问不一致，按访问结构建模，需复核。`);
        type = hasItems ? "array" : "object";
      }
      const originalPath = observation.path.join(".");
      const lineage = unique([...tree.origins, ...(origins.get(observation) ?? [])]);
      const design = lineage.map(key => designs.get(key)).find(Boolean);
      // Link a modeled field back to the screen control group it renders, so UI and contract stay one model.
      const quote = observation.evidence.type === "prd" ? observation.evidence.quote : "";
      const uiGroup = quote ? prd.uiModel?.groups.find(group => quote.includes(group.label)) : undefined;
      const base = {
        name, required: observation.required ?? false, nullable: observation.nullable, enum: type === observation.type ? observation.enum : [],
        ...(observation.example === undefined || type !== observation.type ? {} : { example: observation.example }),
        desc: tree.observation?.desc ?? `前端访问容器 ${fieldPath.join(".")}（业务含义待确认）`,
        role: observation.role, usedAt: unique(tree.usage.map(usage => `${usage.screen}#${usage.component}:${usage.loc}`)),
        source: observation.source, evidence: observation.evidence, confidence: observation.confidence,
        ...(top && direction === "request" ? { location: key.slice(0, key.indexOf(":")) as NonNullable<Field["location"]> } : {}),
        extensions: { "x-original-path": originalPath, "x-usage": observation.usageInferred ? [] : tree.usage,
          "x-source-observations": unique(tree.origins),
          ...(lineage.some(key => key.startsWith("prd-field:") && Number(key.slice(10)) >= prd.fields.length)
            ? { "x-business-supplement": true } : {}),
          ...(design ? { "x-field-design": design } : {}),
          ...(observation.source === "prd" && !tree.usage.length ? { "x-prd-only": true } : {}),
          ...(observation.context ? { "x-ui-context": Object.fromEntries(
            Object.entries(observation.context).filter((entry): entry is [string, string] => typeof entry[1] === "string")) } : {}),
          ...(observation.usageInferred ? { "x-usage-inferred": true } : {}),
          ...(uiGroup && !lineage.some(key => key.startsWith("option-query:")) ? { "x-ui-group": uiGroup.label } : {}),
          ...(lineage.some(key => key.startsWith("option-query:")) ? { "x-option-query": true } : {}),
          ...(observation.context?.boundary === "unified-envelope" ? { "x-unified-envelope": true } : {}),
          ...(observation.required === null ? { "x-required-unknown": true } : {}),
          ...(observation.source === "demo-mock" ? { "x-required-from-example": true } : {}) },
      };
      if (observation.required === null) {
        const pending = unresolvedRequired.get(target) ?? new Set<string>();
        pending.add(fieldPath.join("."));
        unresolvedRequired.set(target, pending);
      }
      if (type === "unknown") target.questions.push(`${fieldPath.join(".")} 类型无法静态确定，需补充 TS/PRD 定义。`);
      const entries = [...tree.children];
      // The option-dictionary shape is a known reading order (name, type, options, pagination), not an alphabetical one.
      const ordered = target.need?.optionQuery ? entries : entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      const children = ordered.map(([childKey, child]) => convert(childKey, child, fieldPath, false)).filter((field): field is Field => Boolean(field));
      if (type === "object") return { ...base, type, children };
      if (type === "array") {
        const item = children.find(field => field.name === "$item");
        if (item) return { ...base, type, items: item };
        target.questions.push(`${fieldPath.join(".")} 数组项结构未知，保留 traced unknown 项。`);
        const { location: _location, ...itemBase } = base;
        return { ...base, type, items: { ...itemBase, name: "$item", type: "unknown", enum: [], desc: "数组项结构待确认" } };
      }
      return { ...base, type };
    }
    const rootsInOrder = [...roots];
    return (target.need?.optionQuery ? rootsInOrder : rootsInOrder.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      .map(([key, tree]) => convert(key, tree, [], true)).filter((field): field is Field => Boolean(field));
  }
  const endpoints: Contract["endpoints"] = [...groups.values()].sort((a, b) => a.hint.key < b.hint.key ? -1 : a.hint.key > b.hint.key ? 1 : 0)
    .map((target, index) => {
      const rootFields = (fields: Field[], direction: "request" | "response") => fields.filter(field => {
        if (!field.name.startsWith("$")) return true;
        target.questions.push(`${direction === "request" ? "请求" : "响应"}根级 ${field.name} 缺少命名父容器，未纳入字段表；需补充接口数据结构。`);
        return false;
      });
      const request = rootFields(fieldsFor(target.observations.filter(field => field.direction === "request"), target, "request"), "request");
      const businessResponse = rootFields(fieldsFor(target.observations.filter(field => field.direction === "response"), target, "response"), "response");
      const optionEnvelope = target.need?.optionQuery?.envelope === true;
      const declaredEnvelope = Object.keys(conventions.envelope).length > 0;
      const hasEnvelope = businessResponse.length > 0 && (optionEnvelope || declaredEnvelope);
      const response = hasEnvelope && !optionEnvelope
        ? wrapResponseFields(businessResponse, conventions.envelope, target.need?.evidence ?? target.hint.evidence)
        : businessResponse;
      const pendingRequired = [...(unresolvedRequired.get(target) ?? [])];
      if (pendingRequired.length) target.questions.push(`${pendingRequired.slice(0, 8).join("、")}${pendingRequired.length > 8
        ? ` 等 ${pendingRequired.length} 个参数` : ""}的必填/必返性未声明，暂按保守值记录，需后端确认。`);
      const usage = uniqueObjects(target.observations.flatMap(field => field.usage));
      const operation = target.need?.operation ?? target.hint.operation
        ?? inferOperation(target.hint.name)
        ?? (target.hint.method === "GET" ? "read" : target.hint.method === "DELETE" ? "delete"
          : ["PUT", "PATCH"].includes(target.hint.method) ? "update" : undefined);
      const observed = target.observations.filter(field => !field.usageInferred);
      const contextual = observed.filter(field => field.context?.label || field.context?.container || field.context?.control);
      let purposeFields = contextual.length ? contextual : observed;
      if (operation === "read") {
        const outputs = purposeFields.filter(field => field.direction === "response");
        const controls = outputs.filter(field => field.context?.control);
        if (controls.length || outputs.length) purposeFields = controls.length ? controls : outputs;
      }
      const purposes = unique(purposeFields.map(field => {
        const context = field.context;
        const containerPurpose = operation !== "read" && context?.container && context.containerControl === "表单";
        const label = containerPurpose ? context.container! : context?.label ?? context?.container;
        const control = containerPurpose ? context.containerControl : context?.control;
        const detail = label ? `${label}${control && !label.endsWith(control) ? control : ""}` : roleLabels[field.role];
        const page = context?.page ?? field.usage[0]?.screen ?? "需求页面";
        return label === page && !control ? page : `${page} · ${detail}`;
      }));
      const linkedInteractions = (demo.interactions ?? []).filter(item => target.sourceKeys.includes(item.id));
      const frontendScenarios = (business?.requirements ?? []).filter(item => item.disposition === "api"
        && target.sourceKeys.includes(`business:${item.id}`) && item.frontend);
      for (const interaction of linkedInteractions) usage.push({ screen: interaction.screen, component: interaction.file,
        loc: interaction.evidence.loc, role: target.hint.method === "GET" ? "filter" : "submit" });
      // A requirement document is a source, not a UI location: only Demo evidence may claim a usage position.
      if (!usage.length && !target.prdOnly && target.hint.evidence.type === "demo") usage.push({
        screen: target.hint.screen, component: target.hint.file, loc: target.hint.evidence.loc,
        role: target.hint.method === "GET" ? "display" : "submit" });
      const purpose = frontendScenarios.length
        ? frontendScenarios.map(item => `${item.frontend!.page} · ${item.frontend!.trigger} → ${item.frontend!.outcome}`).join("；")
        : purposes.join("；") || (linkedInteractions.length
          ? linkedInteractions.map(item => `${target.need?.context?.page ?? item.screen} · ${item.label}按钮${item.event}`).join("；")
          : `${target.hint.screen} · ${target.hint.method === "GET" ? "页面数据查询" : "业务提交"}`);
      const purposeSummary = frontendScenarios.length
        ? unique(frontendScenarios.map(item => `${item.frontend!.page} · ${item.frontend!.trigger}`)).join("；")
        : purpose;
      return {
        id: `EP-${String(index + 1).padStart(3, "0")}`, name: target.need?.optionQuery?.name ?? target.need?.name
          ?? prd.endpoints.find(endpoint => endpoint.key === target.hint.key)?.name ?? target.hint.name,
        scene: unique(usage.map(item => item.screen)).join(" / ") || target.hint.screen, method: target.hint.method, path: target.hint.path,
        pathConfidence: target.proposed ? 0.3 : 0.95, usage,
        evidence: uniqueObjects([target.hint.evidence, ...(target.need ? [target.need.evidence] : []),
          ...linkedInteractions.flatMap(item => [item.evidence, ...(item.requestEvidence ?? [])]), ...target.observations.map(field => field.evidence)]),
        request: { fields: request }, response: { fields: response, envelope: hasEnvelope }, states: [],
        frontendAssumptions: unique(target.assumptions),
        openQuestions: unique(target.questions),
        extensions: { "x-proposed": target.proposed, "x-frontend-status": "pending-review", "x-operation": operation ?? "other",
          "x-source-keys": unique(target.sourceKeys),
          ...(target.prdOnly ? { "x-prd-only": true } : {}),
          "x-requirement-status": target.prdOnly ? "prd-only" : target.proposed ? "candidate" : "source-declared",
          ...(target.formats.length ? { "x-request-formats": z.json().parse(target.formats) } : {}),
          ...(target.need?.optionQuery ? { "x-option-query": z.json().parse(target.need.optionQuery) } : {}),
          ...(optionEnvelope ? { "x-envelope": { code: "int", message: "string", data: "object" } }
            : declaredEnvelope && hasEnvelope ? { "x-envelope": z.json().parse(conventions.envelope) } : {}),
          ...(frontendScenarios.length ? { "x-frontend-scenarios": z.json().parse(frontendScenarios) } : {}),
          "x-prd-sections": z.json().parse(prd.sections.filter(section => target.sourceKeys.includes(section.id)
            || (target.need ? section.needKey === target.need.key : section.endpointKey === target.hint.key))),
          "x-purpose": purpose, "x-purpose-summary": purposeSummary },
      };
    });
  // One shape, one table: an identical request/response structure is defined once and referenced afterwards.
  const shapes = endpoints.flatMap(endpoint => (["request", "response"] as const).map(direction => ({
    endpoint, direction, signature: fieldSignature(endpoint[direction].fields),
    count: flatten(endpoint[direction].fields).length,
  }))).filter(item => item.count >= 3);
  const shapeGroups = new Map<string, typeof shapes>();
  for (const item of shapes) shapeGroups.set(item.signature, [...(shapeGroups.get(item.signature) ?? []), item]);
  const operationKeys = [...Object.keys(operationLabels), "other"];
  const renderRank = (endpoint: Contract["endpoints"][number]) => {
    const index = operationKeys.indexOf(String(endpoint.extensions?.["x-operation"] ?? "other"));
    return index < 0 ? operationKeys.length : index;
  };
  for (const group of shapeGroups.values()) {
    if (group.length < 2) continue;
    // The first table in reading order is the definition; later ones point back to it.
    const ordered = [...group].sort((a, b) => renderRank(a.endpoint) !== renderRank(b.endpoint) ? renderRank(a.endpoint) - renderRank(b.endpoint)
      : a.endpoint.id !== b.endpoint.id ? a.endpoint.id < b.endpoint.id ? -1 : 1
      : a.direction === b.direction ? 0 : a.direction === "request" ? -1 : 1);
    const primary = ordered[0];
    if (!primary) continue;
    for (const item of ordered.slice(1)) item.endpoint.extensions = { ...item.endpoint.extensions,
      "x-shared-with": `${primary.endpoint.id}:${primary.direction}` };
  }
  const contract = contractSchema.parse({
    contractVersion: "0.1", meta: { project: parsed.project, side: "frontend", prdHash: prd.hash,
      ...(parsed.demo ? { demoHash: parsed.demo.hash } : {}),
      generatedAt: parsed.generatedAt ?? new Date().toISOString() },
    conventions, endpoints, openQuestions: unique(questions),
    extensions: { "x-frontend-status": "pending-review", "x-global-conventions-proposed": parsed.conventions === undefined,
      ...(!parsed.demo ? { "x-requirements-only": true } : {}),
      ...(prd.sourceDocuments ? { "x-source-documents": prd.sourceDocuments } : {}),
      ...(business ? { "x-business-analysis": z.json().parse(business) } : {}),
      ...(demo.interactions?.length ? { "x-frontend-interactions": z.json().parse(demo.interactions) } : {}),
      "x-prd-sections": prd.sections },
  });
  const { apiInventory } = buildCoverage({ contract, prd, demo: parsed.demo, businessAnalysis: business });
  contract.extensions!["x-pending-api-requirements"] = z.json().parse(apiInventory.filter(item => item.requirementStatus === "pending"));
  const audit = buildFieldAudit(contract);
  contract.extensions!["x-field-audit"] = z.json().parse(audit);
  for (const item of audit.items.filter(item => item.kind !== "structure" && item.status !== "modeled")) {
    const question = `数据需求“${item.label}”：${item.reason}${item.paths.length ? `（${item.paths.join("、")}）` : ""}。`;
    if (item.endpointId) contract.endpoints.find(endpoint => endpoint.id === item.endpointId)!.openQuestions.push(question);
    else contract.openQuestions.push(question);
  }
  if (prd.uiModel) {
    // The screen is the primary model: one group of homogeneous controls should map to one data shape.
    const mapped = new Map<string, { request: string[]; response: string[] }>();
    for (const endpoint of contract.endpoints) for (const direction of ["request", "response"] as const) {
      for (const { path: fieldPath, field } of flatten(endpoint[direction].fields)) {
        const label = field.extensions?.["x-ui-group"];
        if (typeof label !== "string") continue;
        const entry = mapped.get(label) ?? { request: [], response: [] };
        entry[direction].push(`${endpoint.id}:${fieldPath}`);
        mapped.set(label, entry);
      }
    }
    // An option query returns the same group shape for every group, so each declared group is accounted for.
    const optionEndpoint = contract.endpoints.find(endpoint => endpoint.extensions?.["x-option-query"]);
    const option = optionEndpoint && z.json().safeParse(optionEndpoint.extensions?.["x-option-query"]);
    const optionGroupLabels = new Set(option && option.success && option.data && typeof option.data === "object" && !Array.isArray(option.data)
      && Array.isArray((option.data as { groups?: unknown }).groups)
      ? ((option.data as { groups: { label?: unknown }[] }).groups.map(item => item.label).filter((label): label is string => typeof label === "string")) : []);
    const optionPaths = optionEndpoint ? flatten(optionEndpoint.response.fields).map(({ path: fieldPath }) => `${optionEndpoint.id}:${fieldPath}`) : [];
    const groups = prd.uiModel.groups.map(group => {
      const entry = mapped.get(group.label) ?? { request: [], response: [] };
      const isOptionGroup = optionGroupLabels.has(group.label);
      return { ...group, requestFields: entry.request, responseFields: isOptionGroup ? optionPaths : entry.response,
        mapped: isOptionGroup || Boolean(entry.request.length || entry.response.length) };
    });
    contract.extensions!["x-ui-model"] = z.json().parse({ ...prd.uiModel, groups });
    const missing = groups.filter(group => group.control !== "text" && !group.mapped);
    if (missing.length) contract.openQuestions.push(
      `界面控件组“${missing.slice(0, 6).map(group => group.label).join("、")}”${missing.length > 6 ? ` 等 ${missing.length} 组` : ""}尚未对应到请求或响应字段；核实是否遗漏回显或提交数据。`);
    if (prd.uiModel.shape === "collection" && !contract.endpoints.some(endpoint => endpointOperation(endpoint) === "read")) {
      contract.openQuestions.push(`界面有 ${groups.filter(group => group.control !== "text").length} 个同构控件组，尚无查询回显接口；建议一个查询接口返回全部分组当前值后按返回值渲染，而不是逐控件造接口。`);
    }
  }
  return contract;
}

export const renderInputSchema = z.strictObject({
  contract: contractSchema,
  feature: z.string().trim().min(1).max(4096).optional(),
  apiInventory: apiInventorySchema.optional(),
  coverage: coverageSchema.optional(),
  quality: analysisQualitySchema.optional(),
  sourcePaths: z.strictObject({
    demoRoot: z.string().min(1).refine(value => path.isAbsolute(value)).optional(),
    prdFile: z.string().min(1).refine(value => path.isAbsolute(value)).optional(),
    requirementFiles: z.record(z.string(), z.string().min(1).refine(value => path.isAbsolute(value))).optional(),
  }).optional(),
});
function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("`", "\\`")
    .replaceAll("*", "\\*").replaceAll("[", "\\[").replaceAll("]", "\\]").replaceAll("#", "\\#")
    .replace(/\r?\n/g, "<br>");
}
function flatten(fields: Field[], prefix = ""): { path: string; field: Field }[] {
  return fields.flatMap(field => {
    const at = field.name === "$item" ? `${prefix}[]` : field.name === "$variant" ? `${prefix}|variant` : prefix ? `${prefix}.${field.name}` : field.name;
    return [{ path: at, field }, ...(field.type === "object" ? flatten(field.children, at)
      : field.type === "array" ? flatten([field.items], at) : field.type === "union" ? flatten(field.variants, at) : [])];
  });
}

function fieldSignature(fields: Field[]): string {
  return JSON.stringify(fields.map(field => [field.name, field.type, field.enum,
    ...(field.type === "object" ? [fieldSignature(field.children)] : []),
    ...(field.type === "array" ? [fieldSignature([field.items])] : []),
    ...(field.type === "union" ? [field.variants.map(variant => fieldSignature([variant]))] : [])]));
}

function projectExample(field: Field, value: unknown): unknown {
  if (value === null) return field.nullable || field.type === "unknown" ? null : undefined;
  if (field.enum.length && !field.enum.some(item => item === value)) return undefined;
  if (field.type === "unknown") return value;
  if (field.type === "union") {
    for (const variant of field.variants) {
      const projected = projectExample(variant, value);
      if (projected !== undefined) return projected;
    }
    return undefined;
  }
  if (field.type === "array") {
    if (!Array.isArray(value)) return undefined;
    const projected = value.map(item => projectExample(field.items, item));
    return projected.some(item => item === undefined) ? undefined : projected;
  }
  if (field.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const entries = new Map(Object.entries(value));
    const projected = new Map<string, unknown>();
    for (const child of field.children) {
      const original = String(child.extensions?.["x-original-path"] ?? child.name).split(".").at(-1)!;
      const key = entries.has(original) ? original : child.name;
      if (!entries.has(key)) {
        if (child.required && !child.extensions?.["x-required-unknown"] && !child.extensions?.["x-required-from-example"]) return undefined;
        continue;
      }
      const item = projectExample(child, entries.get(key));
      if (item === undefined) return undefined;
      projected.set(child.name, item);
      entries.delete(key);
    }
    // Keep source example dictionary keys and unbound properties, not just rendered bindings.
    return Object.fromEntries([...projected, ...entries]);
  }
  const valid = field.type === "int" ? typeof value === "number" && Number.isInteger(value)
    : field.type === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === field.type;
  return valid && !(field.required && field.role === "submit" && field.type === "string"
    && typeof value === "string" && !value.trim()) ? value : undefined;
}
function sample(field: Field): unknown {
  if (field.example !== undefined) {
    const projected = projectExample(field, field.example);
    if (projected !== undefined) return projected;
  }
  if (field.type === "object") return Object.fromEntries(field.children.map(child => [child.name, sample(child)]));
  if (field.type === "array") return [sample(field.items)];
  if (field.type === "union") return field.variants.length ? sample(field.variants[0]!) : null;
  if (field.enum.length) return field.enum[0];
  if (field.type === "int" || field.type === "number") return 1;
  if (field.type === "boolean") return true;
  if (field.type === "unknown") return null;
  return field.desc && !/待确认|字段|容器/.test(field.desc) ? `${field.desc}示例` : "示例";
}
function sampleBlock(fields: Field[]) {
  const json = JSON.stringify(Object.fromEntries(fields.map(field => [field.name, sample(field)])), null, 2)
    .replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  const fence = "`".repeat(Math.max(3, 1 + Math.max(0, ...[...json.matchAll(/`+/g)].map(match => match[0].length))));
  return [`${fence}json`, json, fence, ""];
}
function encodedParameters(fields: Field[]): string | undefined {
  if (fields.some(field => !["string", "int", "number", "boolean"].includes(field.type) || field.nullable)) return undefined;
  return new URLSearchParams(fields.map(field => [field.name, String(sample(field))])).toString();
}
function endpointOperation(endpoint: Contract["endpoints"][number]): Operation | "other" {
  const explicit = endpoint.extensions?.["x-operation"];
  if (explicit === "other") return "other";
  if (typeof explicit === "string" && Object.hasOwn(operationLabels, explicit)) return explicit as Operation;
  return inferOperation(endpoint.name) ?? (endpoint.method === "GET" ? "read" : endpoint.method === "DELETE" ? "delete"
    : ["PUT", "PATCH"].includes(endpoint.method) ? "update" : "other");
}

export function renderContractMd(input: z.infer<typeof renderInputSchema>): string {
  const { contract, sourcePaths, feature, coverage, apiInventory, quality } = renderInputSchema.parse(input);
  if (coverage && contract.meta.side === "frontend" &&
    (coverage.prdHash !== contract.meta.prdHash || coverage.demoHash !== contract.meta.demoHash)) {
    throw new AnalysisError("INVALID_INPUT", "Coverage source hashes do not match the rendered contract");
  }
  const savedInventory = apiInventorySchema.safeParse(contract.extensions?.["x-pending-api-requirements"]);
  const pending = savedInventory.success ? savedInventory.data : [];
  const requirementsOnly = contract.extensions?.["x-requirements-only"] === true;
  const sourceDocuments = prdAnalysisSchema.shape.sourceDocuments.safeParse(contract.extensions?.["x-source-documents"]);
  if (apiInventory && JSON.stringify(apiInventory.filter(item => item.requirementStatus === "pending")) !== JSON.stringify(pending)) {
    throw new AnalysisError("INVALID_INPUT", "Pending API inventory does not match the rendered contract");
  }
  function sourceLink(file: string, loc: string, kind: "prd" | "demo" | "image") {
    const source = kind === "prd" && sourceDocuments.success ? sourceDocuments.data?.find(source => source.file === file) : undefined;
    const binary = source?.format === "docx" || source?.format === "xlsx";
    const start = /^L(\d+)/.exec(loc)?.[1];
    const end = /-(\d+)$/.exec(loc)?.[1] ?? start;
    const original = binary ? unique(source.locations.filter(location => {
      const line = Number(/^L(\d+)$/.exec(location.loc)?.[1]);
      return start && line >= Number(start) && line <= Number(end);
    }).map(location => location.sourceLoc)).join("；") : "";
    const absolute = kind === "prd" ? sourcePaths?.requirementFiles?.[file] ?? sourcePaths?.prdFile
      : sourcePaths?.demoRoot ? path.join(sourcePaths.demoRoot, file) : undefined;
    const line = binary ? undefined : start;
    const target = absolute ? `${absolute.replaceAll("\\", "/")}${line ? `:${line}` : ""}` : `${file}#${loc}`;
    const encoded = encodeURI(target).replace(/[<>()#]/g, char => `%${char.charCodeAt(0).toString(16)}`);
    return `[${escape(`${file}:${original || loc}`)}](<${encoded}>)`;
  }
  // Transcript regions carry [IMAGE ...] and 原文/不确定 wrappers; the evidence table shows the business text only.
  function displaySource(text: string) {
    return text.split(/\r?\n/).map(line => line.replace(/^\[IMAGE[^\]]*\]\s*/, "").replace(/^原文：/, "").trim())
      .filter(line => line && !/^不确定：/.test(line)).join("；");
  }
  function provenance(field: Field) {
    const evidence = field.evidence;
    if (evidence.type === "api-doc") return escape(`${evidence.document}:${evidence.loc}`);
    const labels = { prd: "PRD", "demo-type": "类型定义", "demo-mock": "Demo 样本", "demo-binding": "页面绑定", convention: "约定", "api-doc": "接口文档" };
    return `${escape(labels[field.source])}：${sourceLink(evidence.file ?? "prd.md", evidence.loc, evidence.type)}`;
  }
  function codeUsage(field: Field) {
    const usages = field.extensions?.["x-usage"];
    if (!Array.isArray(usages)) return escape(field.usedAt.join("; "));
    return unique(usages.flatMap(usage => {
      if (!usage || typeof usage !== "object" || Array.isArray(usage) || typeof usage.component !== "string" || typeof usage.loc !== "string") return [];
      return [sourceLink(usage.component, usage.loc, "demo")];
    })).join("；");
  }
  function formatFor(endpoint: Contract["endpoints"][number]) {
    const labels: Record<RequestFormat["encoding"], string> = {
      json: "JSON 请求体", urlencoded: "表单请求体", multipart: "multipart 表单（文件及普通字段）", xml: "XML 请求体",
      unknown: "请求体编码待确认", none: requirementsOnly ? "无请求体" : "Demo 未声明请求体",
    };
    const locations = unique(endpoint.request.fields.map(field => field.location ?? "body"));
    const locationsText: string[] = locations.filter(location => location !== "body").map(location =>
      location === "query" ? "URL 查询参数（query）" : location === "path" ? "URL 路径参数（path）"
        : location === "header" ? "HTTP 请求头（header）" : "Cookie 参数（cookie）");
    const parsed = z.array(requestFormatSchema).safeParse(endpoint.extensions?.["x-request-formats"] ?? []);
    const formats = parsed.success ? parsed.data : [];
    const variants = unique(formats.map(format => `${format.encoding}:${format.contentType?.toLowerCase() ?? ""}`));
    let encoding: RequestFormat["encoding"] = variants.length === 1 ? formats[0]!.encoding : "unknown";
    const inconsistent = formats.some(format => {
      if (!format.contentType || !["json", "urlencoded", "multipart", "xml"].includes(format.encoding)) return false;
      const media = format.contentType.split(";")[0]!.trim().toLowerCase();
      return format.encoding === "json" ? media !== "application/json" && !media.endsWith("+json")
        : format.encoding === "urlencoded" ? media !== "application/x-www-form-urlencoded"
        : format.encoding === "xml" ? media !== "text/xml"
        : media !== "multipart/form-data";
    });
    if (inconsistent) encoding = "unknown";
    let bodyText: string;
    if (formats.length) {
      bodyText = formats.map(format => {
        const evidence = format.evidence;
        const source = evidence.type === "api-doc" ? escape(`${evidence.document}:${evidence.loc}`)
          : sourceLink(evidence.file ?? "prd.md", evidence.loc, evidence.type);
        const label = format.encoding === "unknown" && format.contentType
          ? "请求体格式不在支持范围（仅 JSON、表单、multipart、text/xml）" : labels[format.encoding];
        return `${label}${format.contentType ? `，Content-Type: ${escape(format.contentType)}`
          : format.encoding !== "none" ? "，Content-Type 未明确" : ""}${format.encoding === "multipart"
          ? "，文件为二进制 part，boundary 需与实际报文一致" : ""}（${source}）`;
      }).join("；");
      if (variants.length > 1) bodyText = `不同来源的格式声明不一致，待确认：${bodyText}`;
      if (inconsistent) bodyText = `Content-Type 与请求体序列化方式不一致，待确认：${bodyText}`;
      if (encoding === "none" && locations.includes("body")) bodyText += "；已整理的 body 参数如何提交待确认";
    } else if (endpoint.extensions?.["x-proposed"] && locations.includes("body")) {
      encoding = endpointOperation(endpoint) === "upload" ? "multipart" : "json";
      bodyText = encoding === "multipart"
        ? "建议使用 multipart/form-data 上传，boundary 由客户端生成（待后端确认）"
        : "建议使用 JSON 请求体，Content-Type: application/json（待后端确认）";
    } else {
      bodyText = locations.includes("body") ? "请求体编码及 Content-Type 待确认" : "请求体格式未明确";
    }
    if (!locations.length && endpoint.method === "GET") locationsText.push("按 GET 查询整理，URL 参数名称和序列化方式待确认");
    return { text: [...locationsText, bodyText].join("；"), encoding };
  }
  const featureName = feature ?? (contract.meta.project.endsWith("功能") ? contract.meta.project : `${contract.meta.project}功能`);
  const storedBusiness = businessAnalysisSchema.safeParse(contract.extensions?.["x-business-analysis"]);
  // Requirement prose often carries capture caveats; keep the business purpose, not the screenshot disclaimers.
  const cleanPurpose = (value: string) => value.replace(/^来源未标注页面\s*·\s*/u, "")
    .replace(/（[^）]*(?:截图|来源|未出现|待补充|待确认)[^）]*）/gu, "").replace(/\s*·\s*$/, "").trim();
  // These absences are stated once by the evidence line; counting them again as "source issues" is noise.
  const genericSourceIssue = /未提供可明确识别的字段表|未给出接口路径|界面控件已识别，但来源未标注页面或区域/;
  const hasUnifiedEnvelope = contract.endpoints.some(endpoint => endpoint.response.envelope);
  const lines = [`# ${escape(featureName)}前端接口需求说明书 v0.1`, "", "## 文档说明", "",
    requirementsOnly ? "> 依据：需求材料（未取得实现证据）。方法、路径、字段名与示例均为候选，需后端确认。"
      : "> 依据：需求材料与实现证据。方法、路径、字段名与示例均为候选，需后端确认。",
    ...(contract.endpoints.length ? ["> 约定：RESTful（资源名 + HTTP 方法）；请求体仅 application/json、application/x-www-form-urlencoded、multipart/form-data、text/xml。"] : []),
    ...(hasUnifiedEnvelope ? ["> 统一结构：响应为 { code, message, data }，业务字段位于 data。"] : []),
    ...(coverage ? [`> 核查：待归属 ${coverage.summary.pending} 项，待判断 ${coverage.summary.candidate} 项，已归属 ${coverage.summary.attributed} 项，不支持文件 ${coverage.inventory.filter(item => item.status === "unsupported").length} 个，来源问题 ${coverage.sourceIssues.filter(issue => !genericSourceIssue.test(issue)).length} 项；详见分析文件 coverage.json。`] : []),
    ...(quality ? [`> 分析质量：${quality.status === "checks-passed" ? "可验证检查已通过" : "待补充或复核"}（阻塞 ${quality.summary.blocking}，提示 ${quality.summary.warnings}）；详见分析文件 analysis-quality.json。`] : []),
    "", "## 接口需求总览", "", "| 编号 | 操作 | 接口需求 | 请求方式 | 作用 / 触发位置 | 需求状态 |",
    "|---|---|---|---|---|---|"];
  const operations = [...Object.keys(operationLabels), "other"] as (Operation | "other")[];
  const labelFor = (operation: Operation | "other") => operation === "other" ? "操作待确认" : operationLabels[operation];
  const purposeFor = (endpoint: Contract["endpoints"][number]) => cleanPurpose(String(endpoint.extensions?.["x-purpose"] ?? endpoint.scene));
  const summaryFor = (endpoint: Contract["endpoints"][number]) =>
    cleanPurpose(String(endpoint.extensions?.["x-purpose-summary"] ?? purposeFor(endpoint)));
  for (const operation of operations) for (const endpoint of contract.endpoints.filter(item => endpointOperation(item) === operation)) {
    lines.push(`| ${[endpoint.id, labelFor(operation), endpoint.name, `${endpoint.method}${endpoint.extensions?.["x-proposed"] && endpoint.extensions?.["x-option-query"] === undefined ? "（建议）" : ""}`, summaryFor(endpoint),
      endpoint.extensions?.["x-prd-only"] ? requirementsOnly ? "需求依据" : "PRD 要求，Demo 未实现或未关联"
        : endpoint.extensions?.["x-proposed"] ? "候选接口，边界待确认" : "源码声明，发布状态待确认"].map(escape).join(" | ")} |`);
  }
  for (const item of pending) {
    lines.push(`| ${[item.id, item.operation ? operationLabels[item.operation] : "待确认", item.name,
      "待确认", item.purpose, "待核对是否需要接口"].map(escape).join(" | ")} |`);
  }
  if (!contract.endpoints.length && !pending.length) lines.push(`| - | - | 尚未识别接口需求 | - | ${requirementsOnly ? "需补充需求信息" : "需补充 PRD / Demo"} | 待确认 |`);
  lines.push("");
  const parsedInteractions = z.array(interactionSchema).safeParse(contract.extensions?.["x-frontend-interactions"] ?? []);
  const interactions = parsedInteractions.success ? parsedInteractions.data : [];
  lines.push("## 前端交互与接口映射", "",
    ...(interactions.length ? ["事件关联不等于调用链确认；使用位置不代表已确认的触发事件。", ""] : []),
    "| 页面 / 控件 | 交互 / 使用场景 | 接口需求 | 关联状态 | 来源位置 |", "|---|---|---|---|---|");
  const business = businessAnalysisSchema.safeParse(contract.extensions?.["x-business-analysis"]);
  const excluded = new Set(business.success ? business.data.requirements.filter(item => item.disposition === "frontend-only")
    .flatMap(item => item.targets) : []);
  const matchedUsage = new Set<string>();
  // One screen maps to one row: a requirement row and an inferred usage row must not repeat the same pair.
  const renderedPage = new Set<string>();
  const renderedEndpoint = new Set<string>();
  const pageKey = (endpointId: string, page: string) => JSON.stringify([endpointId, page]);
  if (business.success) for (const requirement of business.data.requirements.filter(item => item.frontend)) {
    const endpoints = contract.endpoints.filter(endpoint => Array.isArray(endpoint.extensions?.["x-source-keys"])
      && endpoint.extensions["x-source-keys"].includes(`business:${requirement.id}`));
    const frontend = requirement.frontend!;
    const page = cleanPurpose(frontend.page);
    endpoints.forEach(item => { renderedEndpoint.add(item.id); renderedPage.add(pageKey(item.id, page)); });
    mappingRow(page, `${cleanPurpose(frontend.trigger)} → ${cleanPurpose(frontend.outcome)}`, endpoints.map(item => `${item.id} ${item.name}`).join("；")
      || (requirement.disposition === "frontend-only" ? "不需要接口（当前判断）" : requirement.name),
    requirement.disposition === "frontend-only" ? "需求依据，纯前端效果待核对"
      : endpoints.length ? requirementsOnly ? "需求依据，实现未提供" : "需求推导，代码调用未验证" : "待确认是否需要接口",
    unique(requirement.evidence.filter(item => item.type === "prd").map(item => sourceLink(item.file ?? "prd.md", item.loc, "prd"))).join("；"));
  }
  const mappedPending = new Set<string>();
  const usageKey = (endpointId: string, file: string, loc: string) => JSON.stringify([endpointId, file, loc]);
  function mappingRow(page: string, scene: string, needs: string, status: string, sources: string) {
    lines.push(`| ${[page, scene, needs, status].map(escape).join(" | ")} | ${sources || "-"} |`);
  }
  function mappingStatus(endpoint: Contract["endpoints"][number]) {
    return endpoint.extensions?.["x-prd-only"] ? requirementsOnly ? "需求依据，实现未关联" : "PRD 要求，Demo 关联待确认"
      : endpoint.extensions?.["x-proposed"] ? "候选接口，关联待确认" : "已关联源码声明，调用链待核对";
  }
  for (const interaction of interactions) {
    const endpoints = contract.endpoints.filter(endpoint => {
      const keys = endpoint.extensions?.["x-source-keys"];
      return Array.isArray(keys) && keys.includes(interaction.id);
    });
    const isFrontendOnly = !endpoints.length && (interaction.disposition === "frontend-only" || excluded.has(interaction.id));
    const requirements = pending.filter(item => item.key === interaction.id);
    requirements.forEach(item => mappedPending.add(item.key));
    const names = endpoints.map(endpoint => `${endpoint.id} ${endpoint.name}`);
    mappingRow(`${interaction.screen} · ${interaction.label}`, `${interaction.event}${interaction.handler ? `：${interaction.handler}` : ""}`,
      names.length ? names.join("；") : isFrontendOnly ? "不需要接口（当前判断）"
        : requirements.map(item => `${item.id} ${item.name}`).join("；") || "尚未关联接口",
      endpoints.length ? unique(endpoints.map(endpoint => interaction.requestKeys?.includes(`${endpoint.method} ${endpoint.path}`)
        ? "静态调用链已定位，运行时未验证" : mappingStatus(endpoint))).join("；")
        : isFrontendOnly ? "纯前端效果，判定待核对" : "待确认是否需要接口",
      interaction.evidence.type === "api-doc" ? escape(`${interaction.evidence.document}:${interaction.evidence.loc}`)
        : sourceLink(interaction.file, interaction.evidence.loc, "demo"));
    endpoints.forEach(endpoint => { matchedUsage.add(usageKey(endpoint.id, interaction.file, interaction.evidence.loc));
      renderedEndpoint.add(endpoint.id); renderedPage.add(pageKey(endpoint.id, interaction.screen)); });
  }
  for (const operation of operations) for (const endpoint of contract.endpoints.filter(item => endpointOperation(item) === operation)) {
    if (!endpoint.usage.length) {
      if (renderedEndpoint.has(endpoint.id)) continue;
      mappingRow(requirementsOnly ? "需求页面" : "未关联 Demo 控件", purposeFor(endpoint), `${endpoint.id} ${endpoint.name}`, mappingStatus(endpoint),
        unique(endpoint.evidence.filter(item => item.type === "prd").map(item => sourceLink(item.file ?? "prd.md", item.loc, "prd"))).join("；"));
      continue;
    }
    for (const usage of uniqueObjects(endpoint.usage)) {
      if (matchedUsage.has(usageKey(endpoint.id, usage.component, usage.loc))) continue;
      if (renderedPage.has(pageKey(endpoint.id, usage.screen))) continue;
      renderedPage.add(pageKey(endpoint.id, usage.screen));
      mappingRow(usage.screen || endpoint.scene, `使用位置（${roleLabels[usage.role]}）`, `${endpoint.id} ${endpoint.name}`,
        mappingStatus(endpoint), sourceLink(usage.component, usage.loc, "demo"));
    }
  }
  for (const item of pending.filter(item => !mappedPending.has(item.key))) {
    mappingRow(item.usage.map(usage => usage.screen).join("；") || (requirementsOnly ? "需求页面" : "未关联 Demo 控件"), item.purpose,
      `${item.id} ${item.name}`, "待确认是否需要接口", unique(item.evidence.map(evidence =>
        evidence.type === "api-doc" ? escape(`${evidence.document}:${evidence.loc}`)
          : sourceLink(evidence.file ?? "prd.md", evidence.loc, evidence.type))).join("；"));
  }
  if (!interactions.length && !contract.endpoints.length && !pending.length) {
    mappingRow("未识别", "尚未取得可关联的交互或使用位置", "-", requirementsOnly ? "待补充需求信息" : "待补充 PRD / Demo", "");
  }
  lines.push("");
  for (const operation of operations) {
    const endpoints = contract.endpoints.filter(item => endpointOperation(item) === operation);
    if (!endpoints.length) continue;
    lines.push(`## ${labelFor(operation)}接口`, "");
    for (const endpoint of endpoints) {
      const format = formatFor(endpoint);
      const optionQuery = endpoint.extensions?.["x-option-query"] !== undefined;
      const sourceLabel = endpoint.extensions?.["x-prd-only"]
        ? requirementsOnly ? "需求材料声明，发布状态待确认" : "PRD 声明，发布状态待确认"
        : "Demo 源码声明，发布状态待确认";
      lines.push(`### ${endpoint.id} ${escape(endpoint.name)}`, "",
        `**作用**：${escape(purposeFor(endpoint))}`, "",
        `**请求方式**：${endpoint.method}${optionQuery ? "" : endpoint.extensions?.["x-proposed"] ? "（建议，待后端确认）" : `（${sourceLabel}）`}`, "",
        `**接口路径**：${optionQuery ? escape(endpoint.path) : endpoint.extensions?.["x-proposed"] ? "待后端确认" : `${escape(endpoint.path)}（${sourceLabel}）`}`, "",
        `**请求格式**：${optionQuery && !endpoint.request.fields.length ? "无请求参数。" : format.text}`, "");
      const parsedSections = prdAnalysisSchema.shape.sections.safeParse(endpoint.extensions?.["x-prd-sections"] ?? []);
      const sections = parsedSections.success ? parsedSections.data : [];
      const categoryLabels: Record<PrdAnalysis["sections"][number]["category"], string> = {
        flow: "业务流程", screen: "页面需求", entity: "业务数据", query: "查询需求", action: "业务操作",
        request: "请求参数说明", response: "响应数据说明", validation: "业务校验", exception: "异常场景", unknown: "未分类原文",
      };
      const business = sections.filter(section => section.evidence.type === "prd"
        && !section.evidence.quote.startsWith("|") && !section.evidence.quote.startsWith("#")
        && !/^(?:`{3,}|~{3,})/.test(section.evidence.quote));
      if (business.length) {
        lines.push("**业务依据**", "", "| 分类 | 需求说明 | PRD 位置 |", "|---|---|---|");
        for (const section of uniqueObjects(business)) {
          const evidence = section.evidence;
          if (evidence.type !== "prd") continue;
          lines.push(`| ${escape(categoryLabels[section.category])} | ${escape(displaySource(section.text) || section.heading)} | ${sourceLink(evidence.file ?? "prd.md", evidence.loc, "prd")} |`);
        }
        lines.push("");
      } else {
        const evidence = uniqueObjects(endpoint.evidence.filter(item => item.type === "prd")
          .filter(item => !item.quote.startsWith("|") && !/^(?:`{3,}|~{3,})/.test(item.quote)));
        if (evidence.length) lines.push(`**业务依据**：${evidence.map(item =>
          `${escape(displaySource(item.quote) || item.quote)}（${sourceLink(item.file ?? "prd.md", item.loc, "prd")}）`).join("；")}`, "");
      }
      lines.push("**使用位置**", "",
        ...(endpoint.usage.length ? unique(endpoint.usage.map(usage => `- ${sourceLink(usage.component, usage.loc, "demo")} · ${escape(usage.screen)}`))
          : [requirementsOnly ? optionQuery ? "需求来源（无实现证据）。" : "未取得实现证据，仅记录需求来源。" : "尚未关联 Demo 使用位置，仅有 PRD 依据。"]), "");
      for (const direction of ["request", "response"] as const) {
        const fields = endpoint[direction].fields;
        const rows = flatten(fields);
        if (direction === "request" && optionQuery && !rows.length) {
          lines.push("**请求参数**：无", "");
          continue;
        }
        const sourceGap = (() => {
          if (!storedBusiness.success) return undefined;
          const keys = endpoint.extensions?.["x-source-keys"];
          if (!Array.isArray(keys)) return undefined;
          return storedBusiness.data.requirements
            .filter(requirement => keys.includes(`business:${requirement.id}`))
            .flatMap(requirement => requirement.dataNeeds ?? [])
            .find(need => need.direction === direction && need.sourceGap)?.sourceGap;
        })();
        const shared = String(endpoint.extensions?.["x-shared-with"] ?? "");
        const [sharedId = "", sharedDirection] = shared.split(":") as [string, "request" | "response" | undefined];
        const peer = sharedId && sharedDirection !== direction ? contract.endpoints.find(item => item.id === sharedId) : undefined;
        if (peer && sharedDirection) {
          const peerRows = flatten(peer[sharedDirection].fields);
          const label = sharedDirection === "request" ? "请求" : "响应";
          const diffs = rows.flatMap(({ path, field }) => {
            const other = peerRows.find(item => item.path === path);
            return other && other.field.required !== field.required
              ? [`| ${path} | ${field.required ? "是" : "否"} | ${other.field.required ? "是" : "否"} |`] : [];
          });
          lines.push(direction === "request" ? "**请求参数**" : "**响应参数**", "",
            `与 ${sharedId} 的${label}字段同构（${rows.length} 项，结构与类型相同），定义与示例不重复列出。`, "");
          if (diffs.length) lines.push(`| 参数 | 本接口${direction === "request" ? "必填" : "必返"} | ${sharedId} ${label}${sharedDirection === "request" ? "必填" : "必返"} |`,
            "|---|---|---|", ...diffs, "");
          continue;
        }
        // A table made only of requirement-derived fields states that once instead of on every row.
        const allEstimated = rows.length > 0 && rows.every(({ field }) => field.extensions?.["x-business-supplement"] === true);
        const cells = rows.map(({ path, field }) => {
          const constraints = [
            ...(field.location ? [`位置：${field.location}`] : []),
            ...(field.nullable ? ["可空"] : []),
            ...(field.enum.length ? [`枚举：${JSON.stringify(field.enum)}`] : []),
            ...(typeof field.extensions?.["x-ui-group"] === "string" ? [`控件组：${field.extensions["x-ui-group"]}`] : []),
            ...(field.extensions?.["x-business-supplement"] && !allEstimated ? ["静态推断字段，非源码观测"] : []),
            ...(field.extensions?.["x-field-design"] ? [`${allEstimated ? "业务概念" : "设计建议，非已发布字段；业务概念"}：${
              (field.extensions["x-field-design"] as { sourceLabel: string }).sourceLabel}`] : []),
            ...(field.extensions?.["x-usage-inferred"] && !requirementsOnly ? [field.evidence.type === "prd"
              ? "PRD 要求，Demo 未实现" : "业务要求，Demo 字段访问未确认"] : []),
            ...(field.extensions?.["x-required-from-example"] ? [`${direction === "request" ? "必填性" : "必返性"}仅来自样本，待确认`] : []),
          ];
          const originalPath = String(field.extensions?.["x-original-path"] ?? path).replaceAll(".$item", "[]");
          const usage = codeUsage(field);
          const evidence = field.evidence;
          const source = provenance(field) + (usage && !(evidence.type === "demo"
            && usage === sourceLink(evidence.file, evidence.loc, "demo")) ? `；${usage}` : "");
          if (originalPath !== path) constraints.push(`原始字段：${originalPath}`);
          return { path, field, constraints: constraints.join("；"), source };
        });
        // Empty or constant columns carry no per-row information: render them once, not on every row.
        const showConstraints = cells.some(cell => cell.constraints);
        const showSource = new Set(cells.map(cell => cell.source)).size > 1;
        const requiredText = (field: Field) => field.extensions?.["x-required-unknown"] || field.extensions?.["x-required-from-example"]
          ? "待确认" : field.required ? "是" : "否";
        const columns = ["参数", "类型", direction === "request" ? "必填" : "必返", "说明",
          ...(showConstraints ? ["约束 / 状态"] : []), ...(showSource ? ["来源 / 使用位置"] : [])];
        lines.push(direction === "request" ? "**请求参数**" : "**响应参数**", "",
          ...(allEstimated ? ["本表字段均由需求依据推导，非源码观测；技术名为建议，待后端确认。", ""] : []),
          `| ${columns.join(" | ")} |`, `|${columns.map(() => "---").join("|")}|`);
        if (!rows.length) lines.push(`| ${[sourceGap ? "未获取" : "未声明", "-", "待确认",
          sourceGap ? `来源缺口：${sourceGap}` : "需求未声明参数，不代表接口无参数",
          ...(showConstraints ? ["-"] : []), ...(showSource ? ["-"] : [])].map(escape).join(" | ")} |`);
        for (const cell of cells) {
          const values = [cell.path, cell.field.type, requiredText(cell.field), cell.field.desc,
            ...(showConstraints ? [cell.constraints || "-"] : [])].map(escape);
          lines.push(`| ${[...values, ...(showSource ? [cell.source] : [])].join(" | ")} |`);
        }
        if (!showSource && cells[0]?.source) lines.push("", `全部字段来源：${cells[0].source}`);
        lines.push("");
        if (fields.length) {
          if (rows.some(({ field }) => field.type === "unknown")) lines.push("类型未知的字段以 null 占位，真实类型和结构待确认。", "");
          if (direction === "request") {
            const locations = unique(fields.map(field => field.location ?? "body"));
            for (const location of locations) {
              const parameters = fields.filter(field => (field.location ?? "body") === location);
              const label = location === "body" && format.encoding === "json" ? "JSON 请求体"
                : `${escape(location)} 参数结构${location === "query" ? "，非 JSON 请求体" : ""}`;
              lines.push(`**请求示例（${label}）**`, "", ...sampleBlock(parameters));
              const encoded = encodedParameters(parameters);
              // A single scalar GET query parameter needs no second encoding example; the structure block is enough.
              if (location === "query" && encoded !== undefined && !(endpoint.method === "GET" && parameters.length === 1)) {
                lines.push("**请求示例（URL 查询参数）**", "", "```http",
                  `${endpoint.extensions?.["x-proposed"] ? "接口路径待确认" : `${endpoint.method} ${endpoint.path}`}?${encoded}`, "```", "");
              } else if (location === "body" && format.encoding === "urlencoded" && encoded !== undefined) {
                lines.push("**请求示例（表单编码后的请求体）**", "", "```text", encoded, "```", "");
              } else if (location === "query" && encoded === undefined) {
                lines.push("含嵌套、数组、可空或未知类型参数，URL 序列化规则待确认；不生成编码后的请求示例。", "");
              } else if (location === "body" && format.encoding !== "json") {
                lines.push("以上 JSON 仅展示参数结构，不表示实际发送 JSON；具体编码或文件内容按请求格式提交。", "");
              }
            }
          } else lines.push("**响应结构示例**", "", ...sampleBlock(fields));
        }
      }
      const rules = !optionQuery && storedBusiness.success ? storedBusiness.data.requirements.filter(item =>
        item.frontend && (endpoint.extensions?.["x-source-keys"] as string[] | undefined)?.includes(`business:${item.id}`))
        .flatMap(item => [...item.frontend!.preconditions.map(rule => `前置条件：${rule}`),
          ...item.frontend!.failures.map(rule => `异常场景：${rule}`)]) : [];
      const noise = /必填性|必返性|类型无法静态确定|缺少明确 PRD 业务说明|数组项结构未知|需求依据形成的候选接口|PRD 要求，Demo 未实现|业务补充识别的候选接口|来源缺口|界面控件已识别|未提供可明确识别的字段表|未给出接口路径|尚未对应到请求或响应字段/;
      const notes = endpoint.openQuestions.filter(question =>
        !/必填性|类型无法静态确定|缺少明确 PRD 业务说明|数组项结构未知/.test(question) && !(optionQuery && noise.test(question)));
      const associations = optionQuery ? [] : endpoint.frontendAssumptions.filter(item => item.startsWith("将 ") && item.includes("暂归入唯一请求"));
      if (notes.length || associations.length || rules.length) lines.push("**需求说明**", "",
        ...unique([...notes, ...associations, ...rules]).map(item => `- ${escape(item)}`), "");
    }
  }
  // Source-level absences are stated once in 文档说明; repeating them as gaps buries real, actionable gaps.
  const generic = new RegExp(`(?:${genericSourceIssue.source})|未提供 Demo`);
  const optionQueryPresent = contract.endpoints.some(endpoint => endpoint.extensions?.["x-option-query"] !== undefined);
  const gaps = unique(contract.openQuestions.filter(question => !generic.test(question)
    && !(optionQueryPresent && /界面控件组.*尚未对应|必填\/必返性未声明/.test(question))));
  if (gaps.length) lines.push("## 需求缺口", "",
    ...gaps.slice(0, 8).map(question => `- ${escape(question)}`),
    ...(gaps.length > 8 ? [`- 另 ${gaps.length - 8} 项见完整分析契约及覆盖核查记录。`] : []), "");
  else if (!contract.endpoints.length) lines.push("## 需求缺口", "",
    "- 未识别到可对齐的接口需求；需补充页面、操作与期望结果。", "");
  return `${lines.join("\n")}\n`;
}
