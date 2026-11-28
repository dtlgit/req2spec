import { z } from "zod";
import { contractSchema, evidenceSchema, HTTP_METHODS, usageSchema, type Contract, type Field } from "@req2spec/schema";
import { AnalysisError, businessAnalysisSchema, operationSchema, sha256, type BusinessAnalysis, type DemoAnalysis, type PrdAnalysis } from "@req2spec/analysis-core";
import { businessScope, containsEvidence, validateBusinessAnalysis } from "./business.js";

const text = z.string().min(1);
export const apiInventorySchema = z.array(z.strictObject({
  id: text, key: text, endpointId: text.optional(), name: text, operation: operationSchema.optional(),
  purpose: text, method: z.enum(HTTP_METHODS).optional(), path: text.optional(),
  requirementStatus: z.enum(["source-declared", "prd-only", "candidate", "pending"]),
  evidence: z.array(evidenceSchema), usage: z.array(usageSchema),
}));
export const coverageSchema = z.strictObject({
  version: z.literal("0.1"), prdHash: text, demoHash: text.optional(),
  inventory: z.array(z.strictObject({ file: text, status: z.enum(["analyzed", "unsupported", "ignored"]), reason: text })),
  items: z.array(z.strictObject({
    id: text, kind: z.enum(["section", "need", "endpoint", "interaction", "field", "page", "business"]),
    name: text, status: z.enum(["covered", "attributed", "candidate", "frontend-only", "context", "pending"]),
    endpointIds: z.array(text), evidence: z.array(evidenceSchema), reason: text,
  })),
  sourceIssues: z.array(text),
  summary: z.strictObject({
    total: z.number().int().nonnegative(), covered: z.number().int().nonnegative(), attributed: z.number().int().nonnegative(),
    candidate: z.number().int().nonnegative(),
    frontendOnly: z.number().int().nonnegative(), context: z.number().int().nonnegative(), pending: z.number().int().nonnegative(),
    conclusion: z.enum(["needs-review", "known-items-accounted"]),
  }),
});
export type Coverage = z.infer<typeof coverageSchema>;
export type ApiInventory = z.infer<typeof apiInventorySchema>;
function strings(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
function allFields(fields: Field[]): Field[] {
  return fields.flatMap(field => [field, ...(field.type === "object" ? allFields(field.children)
    : field.type === "array" ? allFields([field.items]) : field.type === "union" ? allFields(field.variants) : [])]);
}

export function buildCoverage(input: { contract: Contract; prd: PrdAnalysis; demo?: DemoAnalysis | undefined; businessAnalysis?: BusinessAnalysis | undefined }) {
  const contract = contractSchema.parse(input.contract);
  const { prd } = input;
  const demo = input.demo ?? { requests: [], fields: [], components: [], files: [], interactions: [], unknowns: [], inventory: [] };
  if (contract.meta.side !== "frontend" || contract.meta.prdHash !== prd.hash || contract.meta.demoHash !== input.demo?.hash) {
    throw new AnalysisError("INVALID_INPUT", "Coverage requires the frontend contract's current PRD and Demo");
  }
  const stored = businessAnalysisSchema.safeParse(contract.extensions?.["x-business-analysis"]);
  const business = validateBusinessAnalysis(input.businessAnalysis ?? (stored.success ? stored.data : undefined), prd, input.demo);
  const linked = (key: string) => contract.endpoints.filter(endpoint => strings(endpoint.extensions?.["x-source-keys"]).includes(key));
  const items: Coverage["items"] = [];
  function record(id: string, kind: Coverage["items"][number]["kind"], name: string,
    evidence: Coverage["items"][number]["evidence"], endpoints: Contract["endpoints"], reason: string,
    status?: Coverage["items"][number]["status"]) {
    // Image transcripts are second-hand sources: they may support a candidate, never a declared item.
    // Attribution closes the item for review: an explicitly linked section/field is accounted for once,
    // while its evidence grade stays candidate. Only unlinked items remain pending.
    const imageOnly = evidence.length > 0 && evidence.every(item => item.type === "image");
    items.push({ id, kind, name, evidence, endpointIds: endpoints.map(item => item.id), reason,
      status: status ?? (!endpoints.length ? "pending"
        : imageOnly || endpoints.some(item => item.extensions?.["x-proposed"] || item.extensions?.["x-prd-only"]) ? "attributed"
        : "covered") });
  }
  const supplementsFor = (key: string) => (business?.requirements ?? []).filter(item => item.targets.includes(key));
  for (const section of prd.sections) {
    const keys = [section.needKey, section.endpointKey].filter((key): key is string => Boolean(key));
    const supplements = (business?.requirements ?? []).filter(item => item.evidence.some(evidence =>
      evidence.type === "prd" && containsEvidence(section.evidence, evidence)));
    const endpoints = [...new Map([...keys.flatMap(linked), ...supplements.flatMap(item => linked(`business:${item.id}`))].map(item => [item.id, item])).values()];
    const context = /^#\s[^#]/.test(section.evidence.type === "prd" ? section.evidence.quote : "") || !section.text.trim();
    const frontendOnly = supplements.some(item => item.disposition === "frontend-only"
      && item.evidence.some(evidence => containsEvidence(evidence, section.evidence))) && !keys.length && !endpoints.length;
    record(`section:${section.id}`, "section", section.heading, [section.evidence], endpoints,
      endpoints.length ? "章节已关联接口；仍需核查未结构化的规则和字段" : frontendOnly ? "业务补充标记为纯前端交互；不代表人工确认"
        : context ? "文档标题或空上下文" : "未关联的原始章节；需语义核对，不能仅按已生成接口计算覆盖",
      frontendOnly ? "frontend-only" : context ? "context" : undefined);
  }
  for (const need of prd.needs ?? []) record(need.key, "need", need.name, [need.evidence], linked(need.key), "PRD 业务需求");
  for (const scenario of prd.frontendScenarios ?? []) {
    const supplements = supplementsFor(scenario.id);
    const endpoints = [...new Map([...linked(scenario.id), ...supplements.flatMap(item => linked(`business:${item.id}`))]
      .map(item => [item.id, item])).values()];
    record(scenario.id, "interaction", scenario.description, [scenario.evidence], endpoints,
      endpoints.length ? "需求中的前端场景已关联接口，代码调用未验证" : "需求中的前端场景，需区分接口需求、纯前端效果和未决项",
      !endpoints.length && supplements.some(item => item.disposition === "frontend-only") ? "frontend-only" : undefined);
  }
  for (const endpoint of prd.endpoints) record(`prd:${endpoint.key}`, "endpoint", endpoint.name, [endpoint.evidence], linked(endpoint.key), "PRD 显式接口");
  for (const request of demo.requests) record(`demo:${request.file}:${request.evidence.loc}:${request.key}`, "endpoint",
    request.name, [request.evidence], linked(request.key), "Demo 显式请求");
  for (const interaction of demo.interactions ?? []) {
    const supplements = supplementsFor(interaction.id);
    const endpoints = linked(interaction.id);
    const excluded = interaction.disposition === "frontend-only" || supplements.some(item => item.disposition === "frontend-only");
    record(interaction.id, "interaction", interaction.label, [interaction.evidence], endpoints,
      excluded ? interaction.disposition === "frontend-only" ? interaction.reason : "业务补充标记纯前端效果；不代表人工确认"
        : endpoints.length ? "事件已关联业务接口" : interaction.reason, excluded && !endpoints.length ? "frontend-only" : undefined);
  }
  const prdFields = [...prd.fields, ...(business?.requirements ?? []).filter(item => item.disposition === "api")
    .flatMap(item => item.fields.map(field => ({ ...field, scope: businessScope(item, prd, input.demo) })))];
  const fieldEndpoints = new Map<string, Contract["endpoints"]>();
  for (const endpoint of contract.endpoints) {
    const keys = new Set([...allFields(endpoint.request.fields), ...allFields(endpoint.response.fields)]
      .flatMap(node => strings(node.extensions?.["x-source-observations"])));
    for (const key of keys) {
      const linked = fieldEndpoints.get(key) ?? [];
      linked.push(endpoint);
      fieldEndpoints.set(key, linked);
    }
  }
  for (const [prefix, fields] of [["prd-field", prdFields], ["demo-field", demo.fields]] as const) {
    for (const [index, field] of fields.entries()) {
      const key = `${prefix}:${index}`;
      const endpoints = fieldEndpoints.get(key) ?? [];
      record(key, "field", `${field.scope}.${field.path.join(".")}`, [field.evidence], endpoints,
        !endpoints.length ? "字段未进入契约；检查归属、方向、命名冲突或不支持的结构"
          : "字段已归属接口；类型与必填性以字段表和质量检查为准",
        endpoints.length ? "attributed" : undefined);
    }
  }
  for (const component of demo.components) {
    const endpoints = contract.endpoints.filter(item => item.usage.some(usage => usage.component === component.file));
    record(`page:${component.file}`, "page", component.screen, [], endpoints,
      endpoints.length ? "页面存在已关联接口；事件和字段分别核查" : "页面无已关联接口；需确认是否纯前端页面");
  }
  for (const requirement of business?.requirements ?? []) {
    const endpoints = linked(`business:${requirement.id}`);
    record(`business:${requirement.id}`, "business", requirement.name, requirement.evidence, endpoints, requirement.reason,
      requirement.disposition === "frontend-only" && !endpoints.length ? "frontend-only" : requirement.disposition === "pending" ? "pending"
        : endpoints.length ? "candidate" : undefined);
  }
  const sourceIssues = [...new Set([...prd.unknowns, ...demo.unknowns, ...contract.openQuestions,
    ...contract.endpoints.flatMap(endpoint => endpoint.openQuestions.map(question => `${endpoint.id}: ${question}`))])].sort();
  const count = (status: Coverage["items"][number]["status"]) => items.filter(item => item.status === status).length;
  const inventory = [...(prd.sourceDocuments ?? []).map(source => ({
    file: source.file, status: "analyzed" as const,
    reason: source.format === "image-transcript"
      ? `图片转写（二手来源）；绑定 ${source.derivedFrom?.imageRef.slice(0, 15) ?? "未登记引用"}，忠实性需人审`
      : `需求输入 ${source.format}；原始位置见 sourceDocuments.locations`,
  })), ...(demo.inventory ?? demo.files.map(file => ({ file, status: "analyzed" as const, reason: "旧分析未记录逐文件解析范围" })))];
  const coverage = coverageSchema.parse({ version: "0.1", prdHash: prd.hash, ...(input.demo ? { demoHash: input.demo.hash } : {}), inventory, items, sourceIssues,
    summary: { total: items.length, covered: count("covered"), attributed: count("attributed"), candidate: count("candidate"),
      frontendOnly: count("frontend-only"), context: count("context"), pending: count("pending"),
      conclusion: count("pending") || count("candidate") || sourceIssues.length || inventory.some(item => item.status === "unsupported")
        ? "needs-review" : "known-items-accounted" } });
  const apiInventory: ApiInventory = contract.endpoints.map(endpoint => {
    const proposed = endpoint.extensions?.["x-proposed"] === true;
    // Image transcripts are second-hand: an endpoint resting only on them can never be "source-declared".
    const imageOnly = endpoint.evidence.length > 0 && endpoint.evidence.every(item => item.type === "image");
    const operation = operationSchema.safeParse(endpoint.extensions?.["x-operation"]);
    return { id: endpoint.id, endpointId: endpoint.id,
      key: sha256(`${proposed ? "candidate" : "declared"}:${endpoint.method} ${endpoint.path}`),
      name: endpoint.name, purpose: String(endpoint.extensions?.["x-purpose"] ?? endpoint.scene),
      ...(operation.success ? { operation: operation.data } : {}), method: endpoint.method,
      ...(!proposed ? { path: endpoint.path } : {}),
      requirementStatus: endpoint.extensions?.["x-prd-only"] === true ? "prd-only"
        : imageOnly ? "candidate" : proposed ? "candidate" : "source-declared",
      evidence: endpoint.evidence, usage: endpoint.usage };
  });
  const pending = items.filter(item => item.status === "pending" && ["interaction", "business"].includes(item.kind)
    && !(prd.frontendScenarios ?? []).some(scenario => scenario.id === item.id));
  for (const [index, item] of pending.entries()) {
    const interaction = demo.interactions?.find(interaction => interaction.id === item.id);
    const operation = interaction?.operation ?? business?.requirements.find(requirement => `business:${requirement.id}` === item.id)?.operation;
    apiInventory.push({ id: `PENDING-${String(index + 1).padStart(3, "0")}`, key: item.id, name: item.name,
      purpose: interaction ? `${interaction.screen} · ${interaction.file}:${interaction.evidence.loc}` : item.reason,
      ...(operation ? { operation } : {}), requirementStatus: "pending", evidence: item.evidence,
      usage: interaction ? [{ screen: interaction.screen, component: interaction.file, loc: interaction.evidence.loc,
        role: operation === "read" ? "display" : "submit" }] : [] });
  }
  return { coverage, apiInventory: apiInventorySchema.parse(apiInventory) };
}
