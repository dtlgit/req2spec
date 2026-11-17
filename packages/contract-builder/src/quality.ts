import { z } from "zod";
import { businessAnalysisSchema, type DemoAnalysis, type PrdAnalysis } from "@req2spec/analysis-core";
import { evidenceSchema, type Contract, type Field } from "@req2spec/schema";
import { containsEvidence } from "./business.js";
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
      "IMAGE_TRANSCRIPT_UNVERIFIED", "IMAGE_REGION_MISSING", "IMAGE_SOURCE_UNREADABLE"]),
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
  for (const scenario of scenarios) if (!reviewed(scenario.id, scenario.evidence)) add("SCENARIO_NOT_REVIEWED", "blocking", scenario.id,
    `场景“${scenario.description}”尚未显式核对接口边界和数据需求`, [scenario.evidence]);
  for (const endpoint of contract.endpoints) {
    const keys = endpoint.extensions?.["x-source-keys"];
    const linked = requirements.filter(requirement => Array.isArray(keys) && keys.includes(`business:${requirement.id}`));
    if (!linked.some(requirement => requirement.frontend)) add("INTERACTION_NOT_MODELED", "blocking", endpoint.id,
      "尚未声明有据的页面、触发条件及预期结果；静态请求或使用位置不代替前端交互分析", endpoint.evidence, endpoint.id);
    function visit(fields: Field[], prefix: string, direction: string) {
      for (const field of fields) {
        const at = `${prefix}${prefix ? "." : ""}${field.name}`;
        if (field.type === "unknown") add("FIELD_NOT_MODELED", "blocking", `${endpoint.id}:${direction}:${at}:type`,
          "字段类型未明确，需补充来源依据或保留为未解决问题", [field.evidence], endpoint.id);
        if (field.required === null) add("FIELD_FACT_UNCONFIRMED", "warning", `${endpoint.id}:${direction}:${at}`,
          `${direction === "request" ? "必填" : "必返"}性未明确，不能由示例或 mock 推断`, [field.evidence], endpoint.id);
        if (field.type === "object") visit(field.children, at, direction);
        if (field.type === "array") visit([field.items], at, direction);
        if (field.type === "union") field.variants.forEach((variant, index) => visit([variant], `${at}|${index}`, direction));
      }
    }
    visit(endpoint.request.fields, "", "request");
    visit(endpoint.response.fields, "", "response");
  }
  for (const item of coverage.items.filter(item => item.status === "pending")) add("API_NOT_MODELED", "blocking", item.id,
    `${item.name}：${item.reason}`, item.evidence);
  if (!contract.endpoints.length) add("API_NOT_MODELED", "blocking", "inventory",
    "尚无接口契约；需要核对是否为纯前端需求，不能发布为空的后端对齐文档", []);
  for (const item of buildFieldAudit(contract).items.filter(item => item.status !== "modeled")) add("FIELD_NOT_MODELED", "blocking",
    item.id, `${item.label}：${item.reason}`, item.evidence, item.endpointId);
  for (const [index, message] of coverage.sourceIssues.entries()) add("SOURCE_LIMITATION", "warning", `source:${index}`, message, []);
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
