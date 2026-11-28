import { lineLoc, type PrdAnalysis, type UiGroup, type UiModel } from "@req2spec/analysis-core";

const labelLimit = 24;
const groupLine = /^\s*(?:[-*+]\s+)?(?<label>[^：:|（(]{2,24})[：:]\s*(?<rest>\S.*)$/u;
const headingLine = /^(#{1,6})\s+(.+)$/u;

function cleanLabel(value: string) {
  return value.replace(/^\d+[.、)]\s*/u, "").replace(/[，,。；;：:\s]+$/u, "").trim();
}

function controlOf(rest: string): { control: UiGroup["control"]; multiple: boolean } | undefined {
  if (/复选框|多选框|勾选|checkbox/iu.test(rest)) return { control: "checkbox", multiple: true };
  if (/单选组|单选框|单选|radio/iu.test(rest)) return { control: "radio", multiple: false };
  if (/下拉|选择框|select/iu.test(rest)) return { control: "select", multiple: false };
  if (/输入框|输入|文本域|input/iu.test(rest)) return { control: "text", multiple: false };
  return undefined;
}

function quotedLabels(value: string) {
  return [...value.matchAll(/[“"「]([^”"」]{1,40})[”"」]/gu)].map(match => match[1]!.trim()).filter(Boolean);
}

function optionLabels(rest: string) {
  const declared = /选项(?:为|是)?[:：]?\s*([^。；;]+)/u.exec(rest)?.[1];
  if (!declared) return [];
  if (/[“"「]/u.test(declared)) return quotedLabels(declared);
  return declared.split(/[、,，/]|\s+或\s+/u).map(item => item.trim()).filter(item => item.length > 0 && item.length <= labelLimit);
}

function selectionOf(rest: string) {
  const explicit = /默认选中\s*[“"「]?([^”"」\s，。；]{1,24})/u.exec(rest)
    ?? /[“"「]([^”"」]{1,24})[”"」]\s*为(?:默认)?选中态/u.exec(rest)
    ?? /([^，。；\s、]{1,24})\s*为(?:默认)?选中态/u.exec(rest);
  if (explicit) return { selected: explicit[1]!.trim(), flag: true as const };
  if (/默认已勾选|已勾选/u.test(rest)) return { selected: "", flag: true as const };
  if (/默认未勾选|未勾选/u.test(rest)) return { selected: "", flag: false as const };
  return undefined;
}

function declaredCount(rest: string) {
  const digits = /([零一二三四五六七八九十两\d]+)\s*(?:项|个)(?:单选|复选)/u.exec(rest)?.[1];
  if (!digits) return undefined;
  const map: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const count = map[digits] ?? Number(digits);
  return Number.isInteger(count) && count > 0 ? count : undefined;
}

function ranges(sections: PrdAnalysis["sections"]) {
  return sections.flatMap(section => {
    const match = /^L(\d+)(?:-(\d+))?$/u.exec(section.evidence.loc);
    return match ? [{ id: section.id, start: Number(match[1]), end: Number(match[2] ?? match[1]) }] : [];
  });
}

/**
 * Reads control groups (checkbox/radio/select/input) from any requirement text, including an image transcript.
 * It records what the screen shows and currently selects; it never claims an API boundary or a backend field.
 */
export function extractUiModel(text: string, file: string, sections: PrdAnalysis["sections"] = []): UiModel {
  const lines = text.split(/\r?\n/u);
  const sectionRanges = ranges(sections);
  const groups: UiGroup[] = [];
  const containers: string[] = [];
  let page: string | undefined;
  let container: string | undefined;
  let depth = 0;
  for (const [index, line] of lines.entries()) {
    const heading = headingLine.exec(line);
    if (heading) {
      depth = heading[1]!.length;
      const name = heading[2]!.trim();
      if (depth === 1 || (depth === 2 && !page)) page = name;
      if (depth <= 3 && /弹窗|对话框|面板|抽屉|表单|设置|配置|页面|列表|详情|选项卡/iu.test(name)) {
        container = name;
        if (!containers.includes(name) && containers.length < 24) containers.push(name);
      }
      continue;
    }
    const match = groupLine.exec(line);
    if (!match?.groups) continue;
    const label = cleanLabel(match.groups.label!);
    const rest = match.groups.rest!.trim();
    if (!label || label.length > labelLimit || /[。！？!?]/u.test(label)) continue;
    const control = controlOf(rest);
    if (!control) continue;
    const lineNumber = index + 1;
    const declared = optionLabels(rest);
    const selection = selectionOf(rest);
    const labels = [...new Set([...declared, ...(selection?.selected ? [selection.selected] : [])])].slice(0, 24);
    const options = labels.map(value => ({
      label: value,
      selected: selection ? value === selection.selected : null,
    }));
    if (control.control === "checkbox" && !options.length) options.push({ label, selected: selection?.flag ?? null });
    const sectionId = sectionRanges.find(item => lineNumber >= item.start && lineNumber <= item.end)?.id;
    const existing = groups.find(item => item.label === label);
    if (existing) {
      if (options.length > existing.options.length) existing.options = options;
      continue;
    }
    if (groups.length >= 64) break;
    groups.push({
      id: `ui-group:${lineNumber}`,
      label,
      control: control.control,
      multiple: control.multiple,
      options,
      ...(container ? { container } : {}),
      ...(page ? { page } : {}),
      ...(sectionId ? { sectionId } : {}),
      ...(declaredCount(rest) ? { optionCount: declaredCount(rest)! } : {}),
      evidence: { type: "prd", file, loc: lineLoc(lineNumber), quote: line.trim() },
    });
  }
  const choices = groups.filter(item => item.control === "radio" || item.control === "checkbox");
  const shape: UiModel["shape"] = choices.length >= 2 ? "collection" : groups.length ? "form" : "unknown";
  const reason = shape === "collection"
    ? `识别到 ${choices.length} 个同构选择组（${choices.map(item => item.label).slice(0, 8).join("、")}），可按一组数据渲染，不必逐控件建模`
    : shape === "form" ? `识别到 ${groups.length} 个输入控件，按表单结构渲染` : "未识别到可复用的控件组";
  return { version: "0.1", shape, containers, groups, reason };
}

/**
 * A homogeneous panel that shows current selections needs one read to render and, when the source names a
 * save/apply control, one submit to persist. Both are requirement-derived candidates, never published APIs.
 */
export function uiNeeds(text: string, file: string, model: UiModel | undefined) {
  if (!model || model.shape !== "collection" || !model.groups.length) return [];
  const lines = text.split(/\r?\n/u);
  const container = model.containers.at(-1) ?? model.groups[0]!.page ?? "配置面板";
  const page = model.groups[0]!.page;
  const needs: NonNullable<PrdAnalysis["needs"]> = [];
  const anchor = model.groups.find(group => group.options.some(option => option.selected !== null)) ?? model.groups[0]!;
  if (model.groups.some(group => group.options.some(option => option.selected !== null))) {
    needs.push({
      key: `need:ui:read:${anchor.id}`,
      name: `读取${container}`,
      operation: "read",
      evidence: anchor.evidence,
      context: { container, ...(page ? { page } : {}) },
    });
  }
  const button = /(?:点击|单击|按下)[^\n。；]{0,16}?(保存|应用|确定|提交|确认)[^\n。；]{0,6}?按钮/u.exec(text);
  if (button) {
    const index = lines.findIndex(line => line.includes(button[0]));
    if (index >= 0) needs.push({
      key: `need:ui:submit:${index + 1}`,
      name: `保存${container}`,
      operation: "update",
      evidence: { type: "prd", file, loc: lineLoc(index + 1), quote: lines[index]!.trim() },
      context: { container, ...(page ? { page } : {}) },
      trigger: `点击${button[1]}按钮`,
    });
  }
  return needs;
}

export function mergeUiModels(models: (UiModel | undefined)[]) {
  const present = models.filter((item): item is UiModel => Boolean(item && item.groups.length));
  if (!present.length) return undefined;
  if (present.length === 1) return present[0]!;
  const groups = present.flatMap((model, index) => model.groups.map(group => ({
    ...group, id: `source:${index + 1}:${group.id}`,
  })));
  const choices = groups.filter(item => item.control === "radio" || item.control === "checkbox");
  return {
    version: "0.1" as const,
    shape: choices.length >= 2 ? "collection" as const : "form" as const,
    containers: [...new Set(present.flatMap(model => model.containers))].slice(0, 24),
    groups: groups.slice(0, 64),
    reason: `合并 ${present.length} 份来源，共 ${groups.length} 个控件，其中 ${choices.length} 个选择组`,
  };
}
