import { z } from "zod";
import { businessAnalysisSchema } from "@req2spec/analysis-core";
import { type Contract, type Field, evidenceSchema } from "@req2spec/schema";

export const fieldAuditSchema = z.strictObject({
  version: z.literal("0.1"),
  items: z.array(z.strictObject({
    id: z.string(), endpointId: z.string().optional(), requirementId: z.string().optional(),
    kind: z.enum(["data-need", "structure", "checklist"]), label: z.string(),
    direction: z.enum(["request", "response"]).optional(), paths: z.array(z.string()),
    status: z.enum(["modeled", "missing", "ambiguous", "incomplete", "source-gap"]),
    reason: z.string(), evidence: z.array(evidenceSchema),
  })),
  summary: z.strictObject({
    dataNeeds: z.number().int().nonnegative(), modeled: z.number().int().nonnegative(),
    missing: z.number().int().nonnegative(), ambiguous: z.number().int().nonnegative(),
    incomplete: z.number().int().nonnegative(), sourceGap: z.number().int().nonnegative(),
    structureIssues: z.number().int().nonnegative(),
    undeclaredRequirements: z.number().int().nonnegative(),
    conclusion: z.enum(["needs-review", "declared-data-needs-modeled", "no-data-needs-declared"]),
  }),
});
export type FieldAudit = z.infer<typeof fieldAuditSchema>;
type Node = { path: string[]; field: Field };
function nodes(fields: Field[], prefix: string[] = []): Node[] {
  return fields.flatMap(field => {
    const path = [...prefix, field.name];
    return [{ path, field }, ...(field.type === "object" ? nodes(field.children, path)
      : field.type === "array" ? nodes([field.items], path)
      : field.type === "union" ? field.variants.flatMap(variant => nodes([variant], prefix)) : [])];
  });
}
const display = (path: string[]) => path.join(".").replace(/\.\$item/g, "[]");
function unresolved(field: Field): boolean {
  return field.type === "unknown" || field.type === "array" && unresolved(field.items)
    || field.type === "object" && (!field.children.length || field.children.some(unresolved))
    || field.type === "union" && field.variants.some(unresolved);
}
function samePath(node: Node, path: string[]) {
  return JSON.stringify(node.path) === JSON.stringify(path)
    || Array.isArray(node.field.extensions?.["x-source-observations"])
      && node.field.extensions["x-source-observations"].length > 0
      && node.field.extensions["x-original-path"] === path.join(".");
}

export function buildFieldAudit(contract: Contract): FieldAudit {
  const items: FieldAudit["items"] = [];
  const indexes = new Map(contract.endpoints.map(endpoint => [endpoint.id, {
    request: nodes(endpoint.request.fields), response: nodes(endpoint.response.fields),
  }]));
  const business = businessAnalysisSchema.safeParse(contract.extensions?.["x-business-analysis"]);
  for (const requirement of business.success ? business.data.requirements : []) {
    if (requirement.disposition !== "api") continue;
    const endpoints = contract.endpoints.filter(endpoint => {
      const keys = endpoint.extensions?.["x-source-keys"];
      return Array.isArray(keys) && keys.includes(`business:${requirement.id}`);
    });
    if (!requirement.dataNeeds?.length && !requirement.optionQuery) {
      items.push({
        id: `checklist:${requirement.id}`, ...(endpoints.length === 1 ? { endpointId: endpoints[0]!.id } : {}),
        requirementId: requirement.id, kind: "checklist", label: `${requirement.name}数据需求清单`,
        paths: [], status: "missing", evidence: requirement.evidence,
        reason: "尚未声明逐接口数据需求，不能核查业务字段完整性；无参数或返回值也需给出有据说明",
      });
    }
    if (requirement.optionQuery) {
      const endpoint = endpoints.length === 1 ? endpoints[0] : undefined;
      const responsePaths = endpoint ? nodes(endpoint.response.fields).map(node => display(node.path)) : [];
      items.push({
        id: `data-need:${requirement.id}:option-query`, ...(endpoint ? { endpointId: endpoint.id } : {}),
        requirementId: requirement.id, kind: "data-need", label: "口径分组与选项", direction: "response",
        paths: responsePaths, status: endpoint && responsePaths.length ? "modeled" : "missing",
        evidence: [requirement.evidence[0]!],
        reason: endpoint && responsePaths.length
          ? "optionQuery 已按分组生成选项字段；字段名为约定，不代表后端已确认"
          : "尚未关联唯一接口或未生成选项字段",
      });
    }
    for (const need of requirement.dataNeeds ?? []) {
      const endpoint = endpoints.length === 1 ? endpoints[0] : undefined;
      const fields = endpoint ? indexes.get(endpoint.id)![need.direction] : [];
      const absent = need.fieldPaths.filter(path => !fields.some(node => samePath(node, path)));
      const incomplete = need.fieldPaths.filter(path => fields.some(node => samePath(node, path) && unresolved(node.field)));
      const sourceGap = need.sourceGap?.trim();
      const status = endpoints.length > 1 ? "ambiguous" : !endpoint ? "missing"
        : !need.fieldPaths.length ? (sourceGap ? "source-gap" : "missing")
        : absent.length ? "missing" : incomplete.length ? "incomplete" : "modeled";
      items.push({
        id: `data-need:${requirement.id}:${need.id}`, ...(endpoint ? { endpointId: endpoint.id } : {}),
        requirementId: requirement.id, kind: "data-need", label: need.label, direction: need.direction,
        paths: (status === "missing" && absent.length ? absent : status === "incomplete" ? incomplete : need.fieldPaths).map(display),
        status, evidence: [need.evidence],
        reason: status === "ambiguous" ? "关联多个接口，字段归属待确认"
          : status === "source-gap" ? `来源缺口：${sourceGap}`
          : !endpoint ? "尚未关联唯一接口" : !need.fieldPaths.length ? "尚未提供对应字段设计"
          : status === "missing" ? "对应字段未进入最终契约" : status === "incomplete" ? "对应字段的类型或嵌套结构未完整建模"
          : "声明的数据需求已有对应字段；不代表语义、必返性或实现已确认",
      });
    }
  }
  for (const endpoint of contract.endpoints) {
    for (const direction of ["request", "response"] as const) {
      for (const { path, field } of indexes.get(endpoint.id)![direction]) {
        const reason = field.type === "unknown" ? "字段类型未知"
          : field.type === "array" && field.items.type === "unknown" ? "数组项结构未知"
          : field.type === "object" && !field.children.length ? "对象子字段未建模；如为动态字典，需明确键和值约定" : undefined;
        if (!reason) continue;
        // The parent array already accounts for its synthetic unknown item.
        if (field.name === "$item" && field.type === "unknown") continue;
        items.push({ id: `structure:${endpoint.id}:${direction}:${path.join(".")}`, endpointId: endpoint.id,
          kind: "structure", label: display(path), direction, paths: [display(path)], status: "incomplete",
          reason, evidence: [field.evidence] });
      }
    }
  }
  const dataNeeds = items.filter(item => item.kind === "data-need");
  const count = (status: FieldAudit["items"][number]["status"]) => dataNeeds.filter(item => item.status === status).length;
  const structureIssues = items.filter(item => item.kind === "structure").length;
  const undeclaredRequirements = items.filter(item => item.kind === "checklist").length;
  return fieldAuditSchema.parse({ version: "0.1", items, summary: {
    dataNeeds: dataNeeds.length, modeled: count("modeled"), missing: count("missing"), ambiguous: count("ambiguous"),
    incomplete: count("incomplete"), sourceGap: count("source-gap"), structureIssues, undeclaredRequirements,
    conclusion: structureIssues || undeclaredRequirements || dataNeeds.some(item => item.status !== "modeled") ? "needs-review"
      : dataNeeds.length ? "declared-data-needs-modeled" : "no-data-needs-declared",
  } });
}
