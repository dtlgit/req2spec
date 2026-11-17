import path from "node:path";
import { AnalysisError } from "@req2spec/analysis-core";
import { checkBudget, compare, DIFF_TYPES, renderInputSchema, type DiffItem, type DiffResult } from "./models.js";

const labels = { MISSING_IN_BACKEND: "后端缺失", TYPE_MISMATCH: "类型不一致", NESTING_MISMATCH: "嵌套层级不一致",
  REQUIRED_MISMATCH: "必填性不一致", ENUM_MISMATCH: "枚举不一致", SEMANTIC_GAP: "语义约定缺口",
  NAMING_MISMATCH: "命名需确认", EXTRA_IN_BACKEND: "后端额外字段" };
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("*", "\\*").replaceAll("_", "\\_")
  .replaceAll("[", "\\[").replaceAll("]", "\\]").replaceAll("|", "\\|").replaceAll("#", "\\#").replace(/\r?\n/g, " ");
const code = (value: string) => {
  const fence = "`".repeat(1 + Math.max(0, ...[...value.matchAll(/`+/g)].map(match => match[0].length)));
  const text = value.replace(/\r?\n/g, " ");
  return `${fence} ${text} ${fence}`;
};
function effect(item: DiffItem) {
  const field = item.frontend ?? item.backend;
  const operation = item.direction === "request" ? "请求组装或提交校验" : field?.role === "filter" ? "筛选取值"
    : field?.role === "pagination" ? "分页计算" : field?.role === "state" ? "状态分支"
      : field?.role === "auth" ? "鉴权取值" : "响应取值或渲染";
  switch (item.type) {
    case "MISSING_IN_BACKEND": return `${operation}依赖的字段缺少后端定义，无法按前端契约对齐。`;
    case "TYPE_MISMATCH": return `${operation}预期的类型与后端声明不同，需检查转换、格式及精度。`;
    case "NESTING_MISMATCH": return `${operation}中的对象访问或数组遍历与后端层级不一致。`;
    case "REQUIRED_MISMATCH": return `${operation}对字段是否存在的假设不同，需核对默认值和缺省分支。`;
    case "ENUM_MISMATCH": return `${operation}依赖的枚举范围不同，状态分支或选项可能无法覆盖。`;
    case "SEMANTIC_GAP": return `${operation}的 ${item.facts.property} 约定不足或不同，边界行为待确认。`;
    case "NAMING_MISMATCH": return `${operation}的字段名称或访问路径不同，业务含义仍需确认。`;
    case "EXTRA_IN_BACKEND": return "前端未声明依赖该字段；不据此断言已有代码受影响。";
  }
}
function endpointLabel(endpoint: NonNullable<DiffItem["endpoint"]["frontend"]>) {
  return endpoint.path.startsWith("/__proposal/") ? `${endpoint.id} ${endpoint.method}（建议，路径待确认）`
    : `${endpoint.id} ${endpoint.method} ${endpoint.path}`;
}

function validateSummary(diff: DiffResult) {
  const ids = new Set(diff.differences.map(item => item.id));
  const conclusion = diff.summary.confirmedP0 ? "blocked" : diff.summary.reviewRequired ||
    diff.notices.some(notice => /^(?:STALE|AMBIGUOUS|PRIMARY_VIEW_ONLY|SOURCE_OPEN_QUESTION)/.test(notice))
    ? "review-required" : "no-confirmed-blockers";
  if (ids.size !== diff.differences.length || diff.summary.total !== diff.differences.length ||
    diff.summary.conclusion !== conclusion ||
    diff.differences.some(item => item.needsHumanConfirm !== (item.reviewReasons.length > 0)) ||
    diff.summary.reviewRequired !== diff.differences.filter(item => item.needsHumanConfirm).length ||
    diff.summary.reviewP0 !== diff.differences.filter(item => item.needsHumanConfirm && item.severity === "P0").length ||
    ["P0", "P1", "P2"].some(severity =>
      diff.summary[`confirmed${severity}` as "confirmedP0"] !== diff.differences.filter(item => item.severity === severity && !item.needsHumanConfirm).length) ||
    DIFF_TYPES.some(type => diff.summary.byType[type] !== diff.differences.filter(item => item.type === type).length)) {
    throw new AnalysisError("INVALID_INPUT", "Diff summary or IDs do not agree with the difference records");
  }
}
export function renderDiffMd(input: unknown): string {
  checkBudget(input);
  const { diff, sourcePaths, feature } = renderInputSchema.parse(input);
  validateSummary(diff);
  for (const absolute of [sourcePaths?.demoRoot, sourcePaths?.prdFile, ...Object.values(sourcePaths?.requirementFiles ?? {})]) {
    if (absolute && !path.isAbsolute(absolute)) throw new AnalysisError("INVALID_INPUT", "Source roots must be absolute local paths");
  }
  function link(file: string, loc: string, kind: "demo" | "prd") {
    const absolute = kind === "demo" && sourcePaths?.demoRoot ? path.resolve(sourcePaths.demoRoot, file)
      : kind === "prd" ? sourcePaths?.requirementFiles?.[file] ?? sourcePaths?.prdFile : undefined;
    if (!absolute) return code(`${file}:${loc}`);
    if (kind === "demo") {
      const relative = path.relative(sourcePaths!.demoRoot!, absolute);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new AnalysisError("INVALID_INPUT", "Evidence path escapes the supplied demo root");
    }
    const source = kind === "prd" ? sourcePaths?.requirementLocations?.[file] : undefined;
    const binary = source?.format === "docx" || source?.format === "xlsx";
    const start = /^L(\d+)/.exec(loc)?.[1], end = /-(\d+)$/.exec(loc)?.[1] ?? start;
    const original = binary ? [...new Set(source.locations.filter(location => {
      const line = Number(/^L(\d+)$/.exec(location.loc)?.[1]);
      return start && line >= Number(start) && line <= Number(end);
    }).map(location => location.sourceLoc))].join("；") : "";
    const line = binary ? undefined : start;
    const url = encodeURI(`${absolute.replaceAll("\\", "/")}${line ? `:${line}` : ""}`).replace(/[<>()#]/g, char => `%${char.charCodeAt(0).toString(16)}`);
    return `[${escape(`${file}:${original || loc}`)}](<${url}>)`;
  }
  function evidence(item: DiffItem) {
    return [item.frontend?.evidence, item.backend?.evidence].flatMap(value => {
      if (!value) return [];
      return [value.type === "api-doc" ? code(`${value.document}:${value.loc}`)
        : value.type === "demo" ? link(value.file, value.loc, "demo") : `${link(value.file ?? "prd.md", value.loc, "prd")} · ${escape(value.quote)}`];
    }).join("；") || "接口或全局约定记录，未附字段级证据。";
  }
  function record(item: DiffItem) {
    const endpoint = item.endpoint.frontend ?? item.endpoint.backend;
    const field = item.frontend?.path ?? item.backend?.path ?? item.facts.property;
    const lines = [`#### ${item.id} ${item.severity} ${labels[item.type]} ${code(field)}`, "",
      `- **差异事实**：${endpoint ? `${code(endpointLabel(endpoint))} · ` : "全局 · "}${item.direction ?? ""} ${code(item.facts.property)}：前端 ${code(JSON.stringify(item.facts.frontend ?? null))}，后端 ${code(JSON.stringify(item.facts.backend ?? null))}。`,
      `- **依据**：${evidence(item)}`,
      `- **影响面**：${item.impacts.map(impact => impact.usage
        ? `${link(impact.usage.component, impact.usage.loc, "demo")} · ${escape(impact.usage.screen)} · ${impact.usage.role}${impact.precision === "endpoint" ? "（仅接口使用位置，字段访问行仍需补齐）" : ""}`
        : "未提供字段级代码位置，无法推断实际受影响行。").join("；")} ${escape(effect(item))}`,
      `- **建议改法（后端）**：${escape(item.suggestions.backend)}`,
      `- **建议改法（前端）**：${escape(item.suggestions.frontend)}`];
    if (item.needsHumanConfirm) lines.push(`- **人工复核**：候选 ${item.severity}，不计入确定阻塞项；${item.reviewReasons.map(code).join("，")}。`);
    if (item.match === "semantic") lines.push("- **匹配状态**：embedding 相似度仅为建议，缺失项与额外项仍保留；需明确确认后才能落库。");
    return [...lines, ""];
  }
  const { summary } = diff;
  const title = feature ? `${feature}前后端契约差异报告`
    : `${diff.project.endsWith("功能") ? diff.project : `${diff.project}功能`}前后端接口契约差异报告`;
  const lines = [`# ${escape(title)}`, "",
    `> 结论：确定 P0 ${summary.confirmedP0} / P1 ${summary.confirmedP1} / P2 ${summary.confirmedP2}；待复核 ${summary.reviewRequired}（候选 P0 ${summary.reviewP0}）。${summary.confirmedP0 ? "需先修确定 P0。" : summary.conclusion === "review-required" ? "需人工复核，不能据此认定可联调。" : "未检测到确定阻塞，不等于已通过联调验收。"}`,
    ""];
  const contractDifference = (item: DiffItem) => item.type === "SEMANTIC_GAP" || !item.direction;
  for (const category of ["参数差异", "契约差异"] as const) {
    const items = diff.differences.filter(item => contractDifference(item) === (category === "契约差异"));
    if (!items.length) continue;
    lines.push(`## ${category}总览`, "", "| 编号 | 接口 | 方向 / 参数 | 差异 | 前端要求 | 后端声明 | 状态 |",
      "|---|---|---|---|---|---|---|");
    for (const item of items) {
      const endpoint = item.endpoint.frontend ?? item.endpoint.backend;
      lines.push(`| ${[item.id, endpoint ? endpointLabel(endpoint) : "全局",
        `${item.direction ?? "契约"} / ${item.frontend?.path ?? item.backend?.path ?? item.facts.property}`,
        `${labels[item.type]}：${item.facts.property}`, JSON.stringify(item.facts.frontend ?? null),
        JSON.stringify(item.facts.backend ?? null), `${item.severity} ${item.needsHumanConfirm ? "待人工复核" : "确定差异"}`].map(escape).join(" | ")} |`);
    }
    lines.push("");
  }
  for (const pending of [false, true]) {
    const records = diff.differences.filter(item => item.needsHumanConfirm === pending);
    if (!records.length) continue;
    lines.push(pending ? "## 需人工复核" : "## 确定差异详情", "");
    const groups = new Map<string, DiffItem[]>();
    for (const item of records) {
      const endpoint = item.endpoint.frontend ?? item.endpoint.backend;
      const key = endpoint ? endpointLabel(endpoint) : "全局约定";
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    for (const [endpoint, items] of [...groups].sort(([a], [b]) => compare(a, b))) {
      lines.push(`### ${escape(endpoint)}`, "");
      items.sort((a, b) => compare(a.severity, b.severity) || compare(a.id, b.id)).forEach(item => lines.push(...record(item)));
    }
  }
  const notices = [...new Set(diff.notices)].filter(notice => !/^(?:EMBEDDINGS_NOT_PROVIDED|MAPPINGS_ARE_PROJECT_SCOPED)/.test(notice)).sort(compare);
  const questions = notices.filter(notice => notice.startsWith("SOURCE_OPEN_QUESTION"));
  const visible = [...notices.filter(notice => !notice.startsWith("SOURCE_OPEN_QUESTION")), ...questions.slice(0, 5)];
  if (notices.length) lines.push("## 来源边界", "", ...visible.map(notice =>
    `- ${escape(notice.replace(/\/__proposal\/\S+/g, "候选接口路径待确认"))}`),
    ...(questions.length > 5 ? [`- 另 ${questions.length - 5} 项来源疑问见完整差异数据。`] : []), "");
  const conversions = diff.matches.filter(match => match.conversion);
  if (conversions.length) lines.push("## 已确认的兼容转换", "");
  for (const match of conversions) lines.push(
    `- ${code(`${match.frontend.method} ${match.frontend.path} ${match.direction}.${match.frontendPath}`)}：${match.conversion!.from} → ${match.conversion!.to}，${link(match.conversion!.usage.component, match.conversion!.usage.loc, "demo")}；${escape(match.conversion!.rationale)}。登记只表示人工确认，不自动修改运行时代码。`, "");
  const markdown = `${lines.join("\n")}\n`;
  if (Buffer.byteLength(markdown) > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Rendered diff exceeds the output size limit");
  return markdown;
}
