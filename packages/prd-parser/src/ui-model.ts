import { lineLoc, type PrdAnalysis, type UiGroup, type UiModel } from "@req2spec/analysis-core";

const labelLimit = 24;
const groupLine = /^\s*(?:[-*+]\s+)?(?<label>[^：:|（(]{2,24})[：:]\s*(?<rest>\S.*)$/u;
const headingLine = /^(#{1,6})\s+(.+)$/u;
// The documented image-transcript form is one semantic unit per paragraph:
// [IMAGE ...] then 原文：<visible text>. Parse that form even though it is not a Markdown list.
const transcriptLine = /^\s*(?:\[IMAGE[^\]]*\]\s*)?原文：\s*(.*)$/u;
const radioMark = /[◉○◎●]/u;
const radioOption = /([◉○◎●])\s*([^◉○◎●]+)/gu;
const checkboxOption = /([☐☑☒])\s*([^☐☑☒]+)/gu;
const buttonRow = /^(?:取消|应用|保存|提交|确定|关闭|重置|查询|筛选|搜索)(?:[\s　]+(?:取消|应用|保存|提交|确定|关闭|重置|查询|筛选|搜索))*$/u;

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

// Section quotes omit blank lines but keep the original loc span. Use the same normalized line
// numbering as the quote so evidence from a control or button line remains verifiable.
function normalizedLineLoc(lines: string[], sections: PrdAnalysis["sections"], lineNumber: number) {
  const range = ranges(sections).find(item => lineNumber >= item.start && lineNumber <= item.end);
  if (!range) return lineLoc(lineNumber);
  const before = lines.slice(range.start - 1, lineNumber).filter(item => item.trim().length > 0).length;
  return lineLoc(range.start + Math.max(0, before - 1));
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
  let pending: { label: string; evidence: UiGroup["evidence"]; lineNumber: number } | undefined;
  const evidenceAt = (lineNumber: number, raw: string): UiGroup["evidence"] => ({
    type: "prd", file, loc: normalizedLineLoc(lines, sections, lineNumber), quote: raw.trim(),
  });
  const addGroup = (input: {
    label: string; control: UiGroup["control"]; multiple: boolean; options: UiGroup["options"];
    evidence: UiGroup["evidence"]; lineNumber: number;
  }) => {
    const existing = groups.find(item => item.label === input.label);
    if (existing) {
      for (const option of input.options) {
        const current = existing.options.find(item => item.label === option.label);
        if (current) { if (option.selected !== null) current.selected = option.selected; }
        else if (existing.options.length < 24) existing.options.push(option);
      }
      if (existing.options.length) existing.optionCount = existing.options.length;
      return;
    }
    if (groups.length >= 64) return;
    const sectionId = sectionRanges.find(item => input.lineNumber >= item.start && input.lineNumber <= item.end)?.id;
    groups.push({
      id: `ui-group:${input.lineNumber}`, label: input.label, control: input.control, multiple: input.multiple,
      options: input.options.slice(0, 24),
      ...(container ? { container } : {}), ...(page ? { page } : {}), ...(sectionId ? { sectionId } : {}),
      optionCount: input.options.length, evidence: input.evidence,
    });
  };
  const readOptions = (content: string, pattern: RegExp) => [...content.matchAll(pattern)]
    .map(match => ({
      label: match[2]!.replace(/[\s　]+$/u, "").trim(),
      selected: /[☑☒◉◎●]/u.test(match[1]!),
    }))
    .filter(option => option.label.length > 0 && option.label.length <= labelLimit)
    .slice(0, 24);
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
      pending = undefined;
      continue;
    }
    // Image transcripts put the visible text after 原文：. Checkboxes and radios are symbols, not prose.
    const transcript = transcriptLine.exec(line);
    if (transcript) {
      const content = transcript[1]!.trim();
      if (radioMark.test(content)) {
        const first = content.search(radioMark);
        const label = cleanLabel(content.slice(0, first));
        const options = readOptions(content.slice(first), radioOption);
        if (label && label.length <= labelLimit && options.length) {
          addGroup({ label, control: "radio", multiple: false, options, evidence: evidenceAt(index + 1, line), lineNumber: index + 1 });
        }
        pending = undefined;
        continue;
      }
      const options = readOptions(content, checkboxOption);
      if (options.length) {
        if (!pending) pending = { label: options[0]!.label, evidence: evidenceAt(index + 1, line), lineNumber: index + 1 };
        addGroup({ label: pending.label, control: "checkbox", multiple: true, options, evidence: pending.evidence, lineNumber: pending.lineNumber });
        continue;
      }
      if (content && content.length <= labelLimit && !buttonRow.test(content) && !/[。！？!?]/u.test(content)) {
        pending = { label: cleanLabel(content), evidence: evidenceAt(index + 1, line), lineNumber: index + 1 };
        continue;
      }
      pending = undefined;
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
      pending = undefined;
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
      evidence: { type: "prd", file, loc: normalizedLineLoc(lines, sections, lineNumber), quote: line.trim() },
    });
    pending = undefined;
  }
  const choices = groups.filter(item => item.control === "radio" || item.control === "checkbox");
  const shape: UiModel["shape"] = choices.length >= 2 ? "collection" : groups.length ? "form" : "unknown";
  const contextNote = groups.length && !containers.length && !page
    ? "；来源未标注页面或区域，接口归属需人工确认" : "";
  const reason = (shape === "collection"
    ? `识别到 ${choices.length} 个同构选择组（${choices.map(item => item.label).slice(0, 8).join("、")}），可按一组数据渲染，不必逐控件建模`
    : shape === "form" ? `识别到 ${groups.length} 个输入控件，按表单结构渲染` : "未识别到可复用的控件组") + contextNote;
  return { version: "0.1", shape, containers, groups, reason };
}

/**
 * A homogeneous panel that shows current selections needs one query by default. "应用/确定/查询/筛选"
 * only re-runs that query; a write requirement needs explicit persistence evidence (保存/提交/再次打开仍生效),
 * so a filter panel never turns into a save endpoint just because it has an apply button.
 */
export function uiNeeds(text: string, file: string, model: UiModel | undefined, sections: PrdAnalysis["sections"] = []) {
  if (!model || model.shape !== "collection" || !model.groups.length) return [];
  const lines = text.split(/\r?\n/u);
  const container = model.containers.at(-1) ?? model.groups[0]!.page ?? "配置面板";
  const page = model.groups[0]!.page;
  const needs: NonNullable<PrdAnalysis["needs"]> = [];
  const anchor = model.groups.find(group => group.options.some(option => option.selected !== null)) ?? model.groups[0]!;
  const actionLine = lines.find(line => /应用|查询|筛选|搜索/u.test(line) && !/保存|提交|持久化/u.test(line));
  const action = actionLine ? (/应用/u.test(actionLine) ? "应用" : /查询/u.test(actionLine) ? "查询"
    : /筛选/u.test(actionLine) ? "筛选" : "搜索") : undefined;
  if (model.groups.some(group => group.options.some(option => option.selected !== null))) {
    needs.push({
      key: `need:ui:read:${anchor.id}`,
      name: `查询${container}`,
      operation: "read",
      evidence: anchor.evidence,
      context: { container, ...(page ? { page } : {}) },
      ...(action ? { trigger: `点击${action}` } : {}),
    });
  }
  // Apply/confirm alone is not persistence evidence; only an explicit save/submit statement adds a write need.
  const persistence = /保存|提交|持久化|写入|存储|再次打开.{0,8}(?:仍|还).{0,8}生效/u.test(text);
  const saveButton = /(?:点击|单击|按下)[^\n。；]{0,24}?(保存|提交|持久化|应用|确定)[^\n。；]{0,12}?按钮/u.exec(text);
  if (persistence && saveButton) {
    const index = lines.findIndex(line => line.includes(saveButton[0]));
    if (index >= 0) needs.push({
      key: `need:ui:submit:${index + 1}`,
      name: `保存${container}`,
      operation: "update",
      evidence: { type: "prd", file, loc: normalizedLineLoc(lines, sections, index + 1), quote: lines[index]!.trim() },
      context: { container, ...(page ? { page } : {}) },
      trigger: `点击${saveButton[1]}按钮`,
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
