import { z } from "zod";
import { contractStructureSchema, type Contract, type Field } from "@req2spec/schema";
import { AnalysisError, MAX_FILE_BYTES } from "@req2spec/analysis-core";

export type Json = z.infer<ReturnType<typeof z.json>>;
export type RecordJson = Record<string, Json>;
export const object = (value: unknown): RecordJson =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordJson : {};
export const string = (value: unknown) => typeof value === "string" ? value : "";
export const pointer = (base: string, key: string) => `${base}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
export const validName = (name: string) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(name);
export const vendor = (value: RecordJson): RecordJson => Object.fromEntries(Object.entries(value).filter(([key]) => key.startsWith("x-")));
export const sourceSchema = z.union([
  z.strictObject({ text: z.string().min(1).max(MAX_FILE_BYTES), fileName: z.string().regex(/^[A-Za-z0-9_.-]+$/).optional() }),
  z.strictObject({ path: z.string().min(1) }),
  z.strictObject({ url: z.url() }),
]);
export const apiDocInputSchema = z.strictObject({
  project: z.string().trim().min(1),
  source: sourceSchema,
  openapiSource: sourceSchema.optional(),
  generatedAt: z.iso.datetime({ offset: true }).optional(),
});
export type ApiDocInput = z.infer<typeof apiDocInputSchema>;
export const auditIssueSchema = z.strictObject({
  code: z.string().min(1), severity: z.enum(["warning", "error"]),
  message: z.string().min(1), document: z.string().min(1), loc: z.string().min(1),
  endpointId: z.string().optional(), fieldPath: z.string().optional(),
});
export type AuditIssue = z.infer<typeof auditIssueSchema>;
export const auditSchema = z.strictObject({
  auditVersion: z.literal("0.1"),
  format: z.enum(["openapi3", "swagger2", "showdoc-html", "generic-html", "markdown"]),
  tier: z.enum(["L1", "L2", "L3"]),
  document: z.string().min(1),
  apiDocHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  summary: z.strictObject({
    endpoints: z.number().int().nonnegative(), fields: z.number().int().nonnegative(),
    lowConfidenceEndpoints: z.number().int().nonnegative(),
    blankDescriptions: z.number().int().nonnegative(), warnings: z.number().int().nonnegative(), errors: z.number().int().nonnegative(),
  }),
  issues: z.array(auditIssueSchema),
});
export const apiDocResultSchema = z.strictObject({
  contract: contractStructureSchema, audit: auditSchema, auditMarkdown: z.string(),
});

export class ParseContext {
  issues: AuditIssue[] = [];
  endpointId: string | undefined;
  nodes = 0;
  constructor(readonly document: string, readonly root: RecordJson) {}
  evidence(loc: string) { return { type: "api-doc" as const, document: this.document, loc }; }
  issue(code: string, message: string, loc: string, severity: AuditIssue["severity"] = "warning") {
    this.issues.push({ code, message, loc, severity, document: this.document,
      ...(this.endpointId ? { endpointId: this.endpointId } : {}) });
  }
  budget(depth: number) {
    if (depth > 48 || ++this.nodes > 25_000) {
      throw new AnalysisError("INPUT_TOO_LARGE", "Expanded API schema exceeds the depth/node safety limit");
    }
  }
}

export function baseContract(project: string, hash: string, generatedAt?: string): Contract {
  return {
    contractVersion: "0.1",
    meta: { project, side: "backend", apiDocHash: hash, generatedAt: generatedAt ?? "1970-01-01T00:00:00Z" },
    conventions: { namingStyle: "preserve", envelope: {}, pagination: {}, auth: "unspecified", timeFormat: "unspecified" },
    endpoints: [], openQuestions: [],
  };
}

export function finishAudit(contract: Contract, ctx: ParseContext, format: z.infer<typeof auditSchema>["format"], tier: "L1" | "L2" | "L3") {
  let fields = 0;
  let blanks = 0;
  const seen = new Set<string>();
  function visit(field: Field, path: string) {
    const key = `${ctx.endpointId}:${path.startsWith("request") ? "request" : "response"}:${field.evidence.loc}:${field.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    fields++;
    if (!field.desc.trim()) {
      blanks++;
      ctx.issues.push({ code: "BLANK_DESCRIPTION", severity: "warning", message: "Field description is empty",
        document: ctx.document, loc: field.evidence.loc, endpointId: ctx.endpointId!, fieldPath: path });
    }
    if (field.type === "object") field.children.forEach(child => visit(child, `${path}.${child.name}`));
    if (field.type === "array") visit(field.items, `${path}[]`);
    if (field.type === "union") field.variants.forEach((child, index) => visit(child, `${path}|${index}`));
  }
  for (const endpoint of contract.endpoints) {
    ctx.endpointId = endpoint.id;
    if (endpoint.parseConfidence === "low") ctx.issue("LOW_CONFIDENCE_ENDPOINT", "Endpoint requires manual source review", endpoint.evidence[0]!.loc);
    for (const direction of ["request", "response"] as const) {
      endpoint[direction].fields.forEach(field => visit(field, `${direction}.${field.location ? `${field.location}:` : ""}${field.name}`));
    }
    const variants = endpoint.extensions?.["x-responses"];
    if (Array.isArray(variants)) variants.forEach((value, index) => {
      const variant = object(value);
      if (variant.root) visit(variant.root as unknown as Field, `response[${string(variant.status)}:${string(variant.mediaType)}:${index}]`);
    });
    const bodies = endpoint.extensions?.["x-request-bodies"];
    if (Array.isArray(bodies)) bodies.forEach((value, index) => {
      const variant = object(value);
      if (variant.root) visit(variant.root as unknown as Field, `request[${string(variant.mediaType)}:${index}]`);
    });
    endpoint.openQuestions = [...new Set(ctx.issues.filter(issue => issue.endpointId === endpoint.id).map(issue => `${issue.code}: ${issue.message} (${issue.loc})`))];
  }
  contract.openQuestions = [...new Set(ctx.issues.filter(issue => !issue.endpointId).map(issue => `${issue.code}: ${issue.message} (${issue.loc})`))];
  const issues = [...new Map(ctx.issues.map(issue => [JSON.stringify(issue), issue])).values()]
    .sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0);
  const audit = auditSchema.parse({
    auditVersion: "0.1", format, tier, document: ctx.document, apiDocHash: contract.meta.side === "backend" ? contract.meta.apiDocHash : "",
    summary: { endpoints: contract.endpoints.length, fields, blankDescriptions: blanks,
      lowConfidenceEndpoints: contract.endpoints.filter(endpoint => endpoint.parseConfidence === "low").length,
      warnings: issues.filter(issue => issue.severity === "warning").length, errors: issues.filter(issue => issue.severity === "error").length },
    issues,
  });
  const cell = (text: string) => text.replaceAll("|", "\\|").replace(/\r?\n/g, " ").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const auditMarkdown = [
    `# ${cell(contract.meta.project)} 后端契约审计报告`, "",
    `来源：${cell(ctx.document)} · ${format} / ${tier} · ${audit.apiDocHash}`, "",
    "状态：代码解析结果，待完整产品的真实文档人工验收。", "",
    `接口 ${audit.summary.endpoints}；字段节点（含多状态/媒体分支）${fields}；说明为空 ${blanks}；低置信度接口 ${audit.summary.lowConfidenceEndpoints}。`, "",
    "| 级别 | 问题 | 接口 / 字段 | 来源位置 | 说明 |", "|---|---|---|---|---|",
    ...issues.map(issue => `| ${issue.severity} | ${issue.code} | ${cell([issue.endpointId, issue.fieldPath].filter(Boolean).join(" / "))} | ${cell(issue.loc)} | ${cell(issue.message)} |`),
    ...(issues.length ? [] : ["| - | 无已检测问题 | - | - | 仍需真实文档人工核对 |"]), "",
  ].join("\n");
  return { contract, audit, auditMarkdown };
}
