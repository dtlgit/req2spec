import { z } from "zod";
import { businessAnalysisSchema, type DemoAnalysis, type PrdAnalysis } from "@req2spec/analysis-core";
import { evidenceSchema, type Contract, type Field } from "@req2spec/schema";
import { containsEvidence, locRange } from "./business.js";
import { buildFieldAudit } from "./field-audit.js";
import { buildImageAudit } from "./image-evidence.js";
import { type Coverage } from "./coverage.js";

export const analysisQualitySchema = z.strictObject({
  version: z.literal("0.1"),
  prdHash: z.string(), demoHash: z.string().optional(),
  status: z.enum(["draft", "needs-review", "checks-passed"]),
  issues: z.array(z.strictObject({
    id: z.string(), code: z.enum(["SEMANTIC_ANALYSIS_MISSING", "SOURCE_NOT_REVIEWED", "SCENARIO_NOT_REVIEWED",
      "INTERACTION_NOT_MODELED", "API_NOT_MODELED", "FIELD_NOT_MODELED", "FIELD_FACT_UNCONFIRMED", "SOURCE_LIMITATION",
      "WRITE_WITHOUT_PERSISTENCE_EVIDENCE", "QUERY_CONTRACT_NOT_MODELED", "OPTION_QUERY_NOT_MODELED", "SOURCE_GAP_UNRESOLVED",
      "RESTFUL_STYLE_DRIFT", "NAMING_CONVENTION_DRIFT", "EVIDENCE_RANGE_LOOSE", "IMAGE_TRANSCRIPT_UNVERIFIED", "IMAGE_REGION_MISSING",
      "IMAGE_SOURCE_UNREADABLE"]),
    severity: z.enum(["blocking", "warning"]), subject: z.string(), message: z.string(),
    endpointId: z.string().optional(), evidence: z.array(evidenceSchema),
  })),
  summary: z.strictObject({
    blocking: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(),
    reviewedSections: z.number().int().nonnegative(), totalSections: z.number().int().nonnegative(),
    reviewedScenarios: z.number().int().nonnegative(), totalScenarios: z.number().int().nonnegative(),
    endpoints: z.number().int().nonnegative(),
    accuracyClaim: z.literal("not-measured"),
  }),
});
export type AnalysisQuality = z.infer<typeof analysisQualitySchema>;

const writeOperations = new Set(["create", "update", "delete"]);
const persistenceWords = /保存|提交|持久化|存储|写入|落库|生效|新增|创建|删除|移除/u;
const applyWords = /应用|确定/u;

function evidenceText(evidence: Contract["endpoints"][number]["evidence"][number]) {
  const raw = "quote" in evidence && evidence.quote ? evidence.quote
    : "snippet" in evidence ? evidence.snippet ?? "" : "";
  return raw.replace(/^\[IMAGE[^\]]*\]\s*/gmu, "").replace(/^原文：/gmu, "").replace(/^不确定：.*$/gmu, "").trim();
}

function endpointEvidenceText(endpoint: Contract["endpoints"][number]) {
  return endpoint.evidence.map(evidenceText).join("\n");
}

function boundToOptionGroup(fields: Field[], labels: Set<string>): boolean {
  return fields.some(field => {
    const group = field.extensions?.["x-ui-group"];
    if (typeof group === "string" && labels.has(group)) return true;
    if (field.type === "object") return boundToOptionGroup(field.children, labels);
    if (field.type === "array") return boundToOptionGroup([field.items], labels);
    if (field.type === "union") return boundToOptionGroup(field.variants, labels);
    return false;
  });
}

function shapeOf(fields: Field[]): string {
  return JSON.stringify(fields.map(field => [field.name, field.type,
    ...(field.type === "object" ? [shapeOf(field.children)] : []),
    ...(field.type === "array" ? [shapeOf([field.items])] : []),
    ...(field.type === "union" ? [shapeOf(field.variants)] : [])]));
}

// "应用/确定" is a query trigger in a filter panel, not proof that anything is persisted.
function hasOnlyApplyEvidence(endpoint: Contract["endpoints"][number], linked: { evidence: Contract["endpoints"][number]["evidence"] }[] = []) {
  const text = [endpointEvidenceText(endpoint), ...linked.flatMap(requirement => requirement.evidence.map(evidenceText))].join("\n");
  return applyWords.test(text) && !persistenceWords.test(text);
}

export function buildAnalysisQuality(input: { contract: Contract; prd: PrdAnalysis; demo?: DemoAnalysis | undefined; coverage: Coverage }): AnalysisQuality {
  const { contract, prd, demo, coverage } = input;
  const business = businessAnalysisSchema.safeParse(contract.extensions?.["x-business-analysis"]);
  const requirements = business.success ? business.data.requirements : [];
  const issues: AnalysisQuality["issues"] = [];
  const add = (code: AnalysisQuality["issues"][number]["code"], severity: "blocking" | "warning", subject: string,
    message: string, evidence: AnalysisQuality["issues"][number]["evidence"], endpointId?: string) => {
    issues.push({ id: `${code}:${subject}`, code, severity, subject, message, evidence, ...(endpointId ? { endpointId } : {}) });
  };
  if (!requirements.length) add("SEMANTIC_ANALYSIS_MISSING", "blocking", "requirements",
    "只有静态抽取结果，尚未提供绑定本次来源的业务语义分析；不能据此声明完整理解需求", []);
  // Exact targets or a quote covering the whole section count as an explicit review declaration.
  // Overlapping quotes alone must not silently account for the rest of a long section.
  const reviewed = (id: string, evidence: z.infer<typeof evidenceSchema>) => requirements.some(requirement =>
    requirement.targets.includes(id) || requirement.evidence.some(quote => containsEvidence(quote, evidence)));
  const sections = prd.sections.filter(section => section.text.trim());
  for (const section of sections) if (!reviewed(section.id, section.evidence)) add("SOURCE_NOT_REVIEWED", "blocking", section.id,
    `需求章节“${section.heading}”尚未显式语义核对；需归属接口、纯前端效果或待确认项`, [section.evidence]);
  const scenarios = [...(prd.frontendScenarios ?? []), ...(prd.needs ?? []).map(need => ({
    id: need.key, description: need.name, evidence: need.evidence,
  }))];
  // A citation far wider than its own quote cannot be re-checked line by line; narrow it instead of trusting it.
  for (const requirement of requirements) for (const evidence of requirement.evidence) {
    if (evidence.type !== "prd" && evidence.type !== "demo") continue;
    const lines = locRange(evidence.loc);
    const quoted = (evidence.type === "prd" ? evidence.quote : evidence.snippet ?? "").split(/\r?\n/).length;
    if (!lines || lines[1] - lines[0] + 1 < 10 || lines[1] - lines[0] + 1 <= quoted * 4) continue;
    add("EVIDENCE_RANGE_LOOSE", "warning", `business:${requirement.id}:${evidence.loc}`,
      `需求“${requirement.name}”的证据定位 ${evidence.loc} 覆盖 ${lines[1] - lines[0] + 1} 行，引文仅 ${quoted} 行；请收窄到真正包含该句的行，否则无法逐行复核`, [evidence]);
  }
  for (const scenario of scenarios) if (!reviewed(scenario.id, scenario.evidence)) add("SCENARIO_NOT_REVIEWED", "blocking", scenario.id,
    `场景“${scenario.description}”尚未显式核对接口边界和数据需求`, [scenario.evidence]);
  const namingPatterns: Partial<Record<Contract["conventions"]["namingStyle"], RegExp>> = {
    snake_case: /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/, camelCase: /^[a-z][A-Za-z0-9]*$/,
    PascalCase: /^[A-Z][A-Za-z0-9]*$/, "kebab-case": /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/,
  };
  const namingStyle = contract.conventions.namingStyle;
  const namingPattern = namingPatterns[namingStyle];
  const preview = (items: string[]) => `${items.slice(0, 6).join("、")}${items.length > 6 ? ` 等 ${items.length} 项` : ""}`;
  for (const endpoint of contract.endpoints) {
    const keys = endpoint.extensions?.["x-source-keys"];
    const linked = requirements.filter(requirement => Array.isArray(keys) && keys.includes(`business:${requirement.id}`));
    if (!linked.some(requirement => requirement.frontend)) add("INTERACTION_NOT_MODELED", "blocking", endpoint.id,
      "尚未声明有据的页面、触发条件及预期结果；静态请求或使用位置不代替前端交互分析", endpoint.evidence, endpoint.id);
    const operation = String(endpoint.extensions?.["x-operation"] ?? "");
    // RESTful resources are nouns; verbs belong in the HTTP method.
    const verbPath = /\/(?:get|query|list|create|add|update|edit|delete|remove|save|apply|search|fetch|load)(?:[A-Z_/]|$)/;
    if (!endpoint.path.startsWith("/__proposal/") && verbPath.test(endpoint.path)) {
      add("RESTFUL_STYLE_DRIFT", "warning", endpoint.id,
        `路径 ${endpoint.path} 含动作动词；RESTful 建议用资源名 + HTTP 方法（如 /data-scopes），把 get/query/create/update/delete/save 等留在方法或操作里`,
        endpoint.evidence, endpoint.id);
    }
    if (writeOperations.has(operation) && hasOnlyApplyEvidence(endpoint, linked)) add("WRITE_WITHOUT_PERSISTENCE_EVIDENCE", "blocking", endpoint.id,
      "写接口的引文只有“应用/确定”类按钮，未声明保存或持久化；若“应用”只是按当前口径重查，应改为查询接口；若确实保存，请补充保存证据",
      endpoint.evidence, endpoint.id);
    if (operation === "read" && linked.length) {
      const linkedText = linked.map(requirement => `${requirement.name} ${requirement.frontend?.trigger ?? ""} ${requirement.frontend?.outcome ?? ""}`).join(" ");
      const sourceText = endpointEvidenceText(endpoint);
      const hasRequest = endpoint.request.fields.length > 0;
      const hasResponse = endpoint.response.fields.length > 0;
      const optionQuery = endpoint.extensions?.["x-option-query"] !== undefined;
      const optionGroups = new Set((prd.uiModel?.groups ?? []).map(group => group.label));
      const optionPanel = prd.uiModel?.shape === "collection" && optionGroups.size >= 2
        && (prd.uiModel.groups.filter(group => group.control !== "text").length >= 2);
      // A panel that renders option groups needs an option query, not the report query that consumes the selected values.
      if (optionPanel && !optionQuery && hasRequest && boundToOptionGroup(endpoint.request.fields, optionGroups)
        && (!hasResponse || shapeOf(endpoint.request.fields) === shapeOf(endpoint.response.fields))) {
        add("OPTION_QUERY_NOT_MODELED", "blocking", endpoint.id,
          hasResponse
            ? "口径/选项面板的响应与请求同构，疑似把选择值回显当成选项数据；用 requirements[].optionQuery 建模无请求参数的选项查询（GET，响应 list[] 分组选项），报表重查另建接口"
            : "口径/选项面板把选项选择值放进了查询请求，响应为空；用 requirements[].optionQuery 建模无请求参数的选项查询（GET，响应 list[] 分组选项），报表重查另建接口并补充结果区证据",
          endpoint.evidence, endpoint.id);
      }
      const hasSourceGap = linked.some(requirement => (requirement.dataNeeds ?? [])
        .some(need => need.direction === "response" && Boolean(need.sourceGap?.trim())));
      const claimsEcho = /回显|已保存|当前配置|已配置|读取配置/u.test(`${endpoint.name} ${linkedText}`);
      const evidenceSupportsEcho = /回显|已保存|当前配置|已配置|读取配置|保存/u.test(sourceText);
      const queryAction = /应用|查询|筛选|搜索/u.test(linkedText);
      const shared = String(endpoint.extensions?.["x-shared-with"] ?? "");
      const [sharedId = "", sharedDirection = ""] = shared.split(":");
      const peer = sharedId && sharedDirection ? contract.endpoints.find(item => item.id === sharedId) : undefined;
      const peerKeys = peer?.extensions?.["x-source-keys"];
      const peerLinked = peer && Array.isArray(peerKeys)
        ? requirements.filter(requirement => peerKeys.includes(`business:${requirement.id}`)) : [];
      const reasons: string[] = [];
      if (!hasRequest && !hasResponse) reasons.push("查询接口的请求与响应均未建模；需补请求参数、响应数据或明确的来源缺口");
      else if (!hasResponse && !hasSourceGap) reasons.push("查询响应未建模，且未声明来源缺口；补可见响应或 sourceGap，不能留空");
      if (claimsEcho && !evidenceSupportsEcho) reasons.push("查询接口声称回显已保存配置，但来源没有保存或配置读取证据；若只是筛选面板，应把口径放入查询请求");
      if (optionQuery && hasRequest) reasons.push("无请求参数的选项查询不应携带报表选择值；把报表重查参数拆到独立需求");
      if (!hasRequest && queryAction && !optionQuery) reasons.push("已声明“应用/查询/筛选”类动作，但查询请求为空；选择组应作为查询参数");
      if (peer && writeOperations.has(String(peer.extensions?.["x-operation"] ?? "")) && hasOnlyApplyEvidence(peer, peerLinked))
        reasons.push(`查询响应复用了 ${peer.id} 的写请求字段，而该写接口没有持久化证据；查询契约未独立建模`);
      if (reasons.length) add("QUERY_CONTRACT_NOT_MODELED", "blocking", endpoint.id, reasons.join("；"), endpoint.evidence, endpoint.id);
    }
    // Unconfirmed requiredness is one unresolved fact per endpoint, not one warning per field.
    const unconfirmed: string[] = [];
    const fromExample: string[] = [];
    const drifted: string[] = [];
    function visit(fields: Field[], prefix: string, direction: string) {
      for (const field of fields) {
        const at = `${prefix}${prefix ? "." : ""}${field.name}`;
        if (field.type === "unknown") add("FIELD_NOT_MODELED", "blocking", `${endpoint.id}:${direction}:${at}:type`,
          "字段类型未明确，需补充来源依据或保留为未解决问题", [field.evidence], endpoint.id);
        if (field.required === null || field.extensions?.["x-required-unknown"] === true) unconfirmed.push(at);
        else if (field.extensions?.["x-required-from-example"] === true) fromExample.push(at);
        if (namingPattern && !field.name.startsWith("$") && !namingPattern.test(field.name)) drifted.push(at);
        if (field.type === "object") visit(field.children, at, direction);
        if (field.type === "array") visit([field.items], at, direction);
        if (field.type === "union") field.variants.forEach((variant, index) => visit([variant], `${at}|${index}`, direction));
      }
    }
    visit(endpoint.request.fields, "", "request");
    visit(endpoint.response.fields, "", "response");
    if (unconfirmed.length) add("FIELD_FACT_UNCONFIRMED", "warning", `${endpoint.id}:required`,
      `${preview(unconfirmed)} 的必填/必返性未声明；不能由示例或 mock 推断，需后端确认`, [], endpoint.id);
    if (fromExample.length) add("FIELD_FACT_UNCONFIRMED", "warning", `${endpoint.id}:required-example`,
      `${preview(fromExample)} 的必填/必返性仅来自样本，需后端确认`, [], endpoint.id);
    if (drifted.length) add("NAMING_CONVENTION_DRIFT", "warning", `${endpoint.id}:naming`,
      `契约约定 ${namingStyle}，但 ${preview(drifted)} 不符合该命名风格；需统一命名或修改约定`, [], endpoint.id);
  }
  for (const item of coverage.items.filter(item => item.status === "pending")) add("API_NOT_MODELED", "blocking", item.id,
    `${item.name}：${item.reason}`, item.evidence);
  if (!contract.endpoints.length) add("API_NOT_MODELED", "blocking", "inventory",
    "尚无接口契约；需要核对是否为纯前端需求，不能发布为空的后端对齐文档", []);
  for (const item of buildFieldAudit(contract).items.filter(item => item.status !== "modeled")) {
    if (item.status === "source-gap") {
      add("SOURCE_GAP_UNRESOLVED", "blocking", item.id,
        `${item.label}：${item.reason}；strict 发布前需补充来源或调整接口范围，draft 可保留该缺口`, item.evidence, item.endpointId);
    } else {
      add("FIELD_NOT_MODELED", "blocking", item.id, `${item.label}：${item.reason}`, item.evidence, item.endpointId);
    }
  }
  // Source-level absences already appear once in the document introduction; do not turn them into per-run warning noise.
  const genericSourceIssue = /未提供可明确识别的字段表|未给出接口路径|界面控件已识别，但来源未标注页面或区域/;
  for (const [index, message] of coverage.sourceIssues.entries()) {
    if (!genericSourceIssue.test(message)) add("SOURCE_LIMITATION", "warning", `source:${index}`, message, []);
  }
  for (const file of coverage.inventory.filter(file => file.status === "unsupported")) add("SOURCE_LIMITATION", "blocking", file.file,
    `未支持的来源文件：${file.reason}`, []);
  for (const issue of buildImageAudit(prd, contract)) add(issue.code,
    issue.code === "IMAGE_SOURCE_UNREADABLE" ? "blocking" : "warning", issue.subject, issue.message, []);
  const blocking = issues.filter(issue => issue.severity === "blocking").length;
  return analysisQualitySchema.parse({
    version: "0.1", prdHash: prd.hash, ...(demo ? { demoHash: demo.hash } : {}),
    status: !requirements.length ? "draft" : blocking ? "needs-review" : "checks-passed", issues,
    summary: { blocking, warnings: issues.length - blocking, endpoints: contract.endpoints.length,
      totalSections: sections.length, reviewedSections: sections.filter(section => reviewed(section.id, section.evidence)).length,
      totalScenarios: scenarios.length, reviewedScenarios: scenarios.filter(scenario => reviewed(scenario.id, scenario.evidence)).length,
      accuracyClaim: "not-measured" },
  });
}
