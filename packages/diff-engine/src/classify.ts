import type { Field } from "@req2spec/schema";
import { compare, routeKey, stable, type DiffItem, type MappingData } from "./models.js";
import { impacts, nullableUnknown, requiredUnknown, snapshot, uncertainty, type Direction, type Endpoint, type Node } from "./fields.js";
import { type EndpointPair, type FieldPair } from "./match.js";

type Draft = Omit<DiffItem, "id">;
export class Classifier {
  differences: Draft[] = [];
  constructor(readonly data: MappingData) {}
  emit(type: DiffItem["type"], property: string, frontend: unknown, backend: unknown,
    fEndpoint?: Endpoint, bEndpoint?: Endpoint, direction?: Direction, f?: Node, b?: Node,
    tier: DiffItem["match"] = "none", extraReasons: string[] = [], forcedSeverity?: DiffItem["severity"]) {
    const uses = impacts(fEndpoint, f);
    const reasons = [...uncertainty(fEndpoint, f, direction), ...uncertainty(bEndpoint, b, direction), ...extraReasons];
    if (fEndpoint && bEndpoint && tier !== "confirmed" && fEndpoint.path !== bEndpoint.path &&
      !this.data.entries.some(entry => routeKey(entry.mapping.frontend) === routeKey(fEndpoint) &&
        routeKey(entry.mapping.backend) === routeKey(bEndpoint))) reasons.push("ENDPOINT_ALIGNMENT_REQUIRES_REVIEW");
    if (f && uses.some(impact => impact.precision !== "field")) reasons.push("FIELD_USAGE_NOT_PRECISE");
    if (type === "NAMING_MISMATCH" || tier === "semantic") reasons.push("MAPPING_REQUIRES_CONFIRMATION");
    if (type === "SEMANTIC_GAP") reasons.push("SEMANTICS_REQUIRE_REVIEW");
    const reviewReasons = [...new Set(reasons)].sort(compare);
    const severity = forcedSeverity ?? (type === "EXTRA_IN_BACKEND" ? "P2"
      : type === "MISSING_IN_BACKEND" ? !f || ["submit", "display", "state", "auth"].includes(f.field.role) ? "P0" : "P1"
        : ["TYPE_MISMATCH", "NESTING_MISMATCH"].includes(type) ? "P0"
          : type === "REQUIRED_MISMATCH" && direction === "request" ? "P0" : "P1");
    const fieldLabel = f?.path ?? b?.path ?? property;
    const backendSuggestion = type === "MISSING_IN_BACKEND" ? `补充或明确 ${fieldLabel}${f ? `: ${f.field.type}` : " 接口定义"}，提供对应文档证据。`
      : type === "EXTRA_IN_BACKEND" ? "确认额外字段是否属于当前接口，保留向后兼容。"
        : type === "NAMING_MISMATCH" ? `确认 ${fieldLabel} 与 ${b?.path ?? property} 的业务含义，再登记映射；不要仅凭相似度改名。`
          : type === "TYPE_MISMATCH" ? `将 ${fieldLabel} 的声明及实际取值对齐为前端 ${f?.field.type ?? "所需类型"}；若保留后端类型，明确范围、精度和兼容转换约定。`
            : type === "NESTING_MISMATCH" ? `对齐 ${fieldLabel} 的数组/对象层级和子字段路径，提供真实结构示例；不要仅通过改名掩盖层级差异。`
              : type === "REQUIRED_MISMATCH" ? `明确 ${fieldLabel} 是否确需必填，以及缺参、缺字段时的默认值或错误行为。`
                : type === "ENUM_MISMATCH" ? `对齐 ${fieldLabel} 的完整枚举及每个值的业务含义，覆盖前端依赖的状态分支，不仅修改展示文案。`
                  : `补齐 ${fieldLabel} 的 ${property} 约定及边界示例，明确空值、分页总数、状态或错误处理中的对应行为。`;
    const frontendSuggestion = type === "TYPE_MISMATCH" ? "调整实际调用或渲染代码的类型处理；仅在兼容转换已实现且人工确认后登记转换。"
      : type === "EXTRA_IN_BACKEND" ? "不使用的额外字段可忽略，不将其自动加入前端需求。"
        : type === "NESTING_MISMATCH" ? `在影响位置按确认后的真实结构调整 ${fieldLabel} 的对象访问、数组遍历和空集合处理，并同步类型声明。`
          : type === "REQUIRED_MISMATCH" ? direction === "request"
            ? `在请求组装和提交校验位置调整 ${fieldLabel} 的必填校验、默认值或省略规则。`
            : `在取值和渲染位置调整 ${fieldLabel} 的缺省处理，不将后端可缺字段断言为始终存在。`
            : type === "ENUM_MISMATCH" ? `在 ${fieldLabel} 的状态分支和筛选选项中对齐枚举，保留未知值兜底。`
              : type === "NAMING_MISMATCH" ? `业务含义确认后，在影响位置调整 ${fieldLabel} 的请求键或响应访问路径，并登记该接口和方向的映射。`
                : type === "MISSING_IN_BACKEND" ? `在影响位置确认 ${fieldLabel} 是否仍属必要输入/展示；若采用替代字段或服务端派生值，调整请求、绑定和校验后更新契约。`
                  : `在影响位置按确认后的 ${property} 约定调整 ${fieldLabel} 的边界处理，并同步契约及测试。`;
    this.differences.push({
      type, severity, needsHumanConfirm: reviewReasons.length > 0, reviewReasons,
      endpoint: {
        ...(fEndpoint ? { frontend: { id: fEndpoint.id, method: fEndpoint.method, path: fEndpoint.path } } : {}),
        ...(bEndpoint ? { backend: { id: bEndpoint.id, method: bEndpoint.method, path: bEndpoint.path } } : {}),
      }, ...(direction ? { direction } : {}), ...(f ? { frontend: snapshot(f) } : {}), ...(b ? { backend: snapshot(b) } : {}),
      match: tier, facts: { property, ...(frontend !== undefined ? { frontend: frontend as DiffItem["facts"]["frontend"] } : {}),
        ...(backend !== undefined ? { backend: backend as DiffItem["facts"]["backend"] } : {}) }, impacts: uses,
      suggestions: { backend: backendSuggestion, frontend: frontendSuggestion },
    });
  }
  compareField(endpoint: EndpointPair, direction: Direction, pair: FieldPair) {
    const { frontend: f, backend: b, tier, mapping } = pair;
    const ff = f.field, bf = b.field;
    const emit = (type: DiffItem["type"], property: string, fv: unknown, bv: unknown, reasons: string[] = []) =>
      this.emit(type, property, fv, bv, endpoint.frontend, endpoint.backend, direction, f, b, tier, reasons);
    const container = (field: Field) => ["array", "object"].includes(field.type);
    if (ff.type !== bf.type) {
      if (container(ff) || container(bf)) emit("NESTING_MISMATCH", "type", ff.type, bf.type);
      else if (!mapping?.conversion) emit("TYPE_MISMATCH", "type", ff.type, bf.type);
    } else if (ff.type === "union" && bf.type === "union") {
      const types = (field: typeof ff) => field.variants.map(variant => variant.type).sort(compare);
      if (stable(types(ff)) !== stable(types(bf))) emit("TYPE_MISMATCH", "variants", types(ff), types(bf));
    }
    if (tier === "nesting" || f.namespace !== b.namespace ||
      stable(f.ancestors.map(field => field.type)) !== stable(b.ancestors.map(field => field.type))) {
      emit("NESTING_MISMATCH", "fieldPath", f.path, b.path);
    }
    if (ff.required !== bf.required) emit("REQUIRED_MISMATCH", "required", ff.required, bf.required,
      requiredUnknown(f) || requiredUnknown(b) ? ["REQUIREDNESS_NOT_DOCUMENTED"] : []);
    if (ff.nullable !== bf.nullable) emit("SEMANTIC_GAP", "nullable", ff.nullable, bf.nullable,
      nullableUnknown(f) || nullableUnknown(b) ? ["NULLABILITY_NOT_DOCUMENTED"] : []);
    const enums = (field: Field) => [...field.enum].sort((a, b) => compare(stable(a), stable(b)));
    if (stable(enums(ff)) !== stable(enums(bf))) emit("ENUM_MISMATCH", "enum", enums(ff), enums(bf),
      ff.extensions?.["x-enum-prose"] || bf.extensions?.["x-enum-prose"] ? ["ENUM_NOT_STRUCTURED"] : []);
    if (tier === "normalized" && f.path !== b.path) {
      const cosmetic = (path: string) => path.replace(/[A-Za-z_][A-Za-z0-9_-]*/g, name => name.replaceAll("_", "").replaceAll("-", "").toLowerCase());
      if (!(this.data.namingStyle && cosmetic(f.path) === cosmetic(b.path))) emit("NAMING_MISMATCH", "fieldPath", f.path, b.path);
    }
    for (const key of ["x-error-codes", "x-pagination", "x-state-enums", "x-null-semantics", "x-envelope"]) {
      const expected = ff.extensions?.[key];
      if (expected !== undefined && stable(expected) !== stable(bf.extensions?.[key])) emit("SEMANTIC_GAP", key, expected, bf.extensions?.[key] ?? null);
    }
    const fSchema = ff.extensions?.["x-schema"], bSchema = bf.extensions?.["x-schema"];
    const format = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>).format : undefined;
    if (format(fSchema) !== undefined && format(fSchema) !== format(bSchema)) emit("SEMANTIC_GAP", "format", format(fSchema), format(bSchema) ?? null);
    if (ff.desc.trim() && !/待确认|待 PRD|业务含义待/.test(ff.desc) && !bf.desc.trim()) emit("SEMANTIC_GAP", "description", ff.desc, "");
  }
  unmatched(fEndpoint: Endpoint | undefined, bEndpoint: Endpoint | undefined, direction: Direction, f: Node[], b: Node[], staleFrontend: string[] = []) {
    for (const node of f.filter(node => node.leaf)) this.emit("MISSING_IN_BACKEND", "fieldPath", node.path, null,
      fEndpoint, bEndpoint, direction, node, undefined, "none", staleFrontend.includes(node.path) ? ["STALE_MAPPING_REQUIRES_REVIEW"] : []);
    for (const node of b.filter(node => node.leaf)) this.emit("EXTRA_IN_BACKEND", "fieldPath", null, node.path,
      fEndpoint, bEndpoint, direction, undefined, node);
  }
  endpointSemantics(pair: EndpointPair) {
    const { frontend: f, backend: b } = pair;
    if (pair.tier === "normalized") this.emit("NAMING_MISMATCH", "endpointPath", f.path, b.path, f, b, undefined, undefined, undefined, pair.tier);
    if (f.response.envelope !== b.response.envelope) this.emit("SEMANTIC_GAP", "response.envelope", f.response.envelope, b.response.envelope, f, b);
    for (const key of ["x-error-codes", "x-pagination", "x-state-enums", "x-null-semantics", "x-envelope"]) {
      if (f.extensions?.[key] !== undefined && stable(f.extensions[key]) !== stable(b.extensions?.[key]))
        this.emit("SEMANTIC_GAP", key, f.extensions[key], b.extensions?.[key] ?? null, f, b);
    }
  }
}
