import { z } from "zod";
import { evidenceSchema } from "@req2spec/schema";
import { type DemoAnalysis, type PrdAnalysis } from "./models.js";
import { lineLoc } from "./io.js";

export const sourceSearchSchema = z.strictObject({
  query: z.string().trim().min(1).max(200),
  feature: z.string().trim().min(1).max(200).optional(),
  file: z.string().min(1).optional(),
  source: z.enum(["prd", "demo", "all"]).default("all"),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(20).default(8),
});
export const sourceHitSchema = z.strictObject({
  id: z.string(), source: z.enum(["prd", "demo"]), title: z.string(),
  score: z.number(), matchedTerms: z.array(z.string()), evidence: evidenceSchema,
  relatedKeys: z.array(z.string()),
});
export type SourceHit = z.infer<typeof sourceHitSchema>;
const normalize = (text: string) => text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
  .replace(/功能$/u, "").replace(/[\s_\-·/]+/g, "");
function terms(query: string) {
  const parts = query.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+|[\u3400-\u9fff]+/g) ?? [];
  return [...new Set(parts.flatMap(part => {
    const value = normalize(part);
    return /[\u3400-\u9fff]/u.test(value) && value.length > 2
      ? [value, ...Array.from({ length: value.length - 1 }, (_, i) => value.slice(i, i + 2))] : [value];
  }).filter(Boolean))];
}

// Lexical retrieval locates evidence; a score never confirms business meaning or a call chain.
export function searchSources(prd: PrdAnalysis | undefined, demo: DemoAnalysis | undefined,
  input: z.input<typeof sourceSearchSchema>) {
  const options = sourceSearchSchema.parse(input);
  const tokens = terms(options.query), exact = normalize(options.query), feature = options.feature && normalize(options.feature);
  const hits: SourceHit[] = [];
  function add(id: string, source: "prd" | "demo", title: string, evidence: SourceHit["evidence"], keys: string[]) {
    const file = evidence.type === "api-doc" ? evidence.document : evidence.file;
    if (options.source !== "all" && options.source !== source || options.file && file !== options.file) return;
    const quote = evidence.type === "prd" ? evidence.quote : evidence.type === "demo" ? evidence.snippet ?? "" : "";
    const content = normalize(`${title}\n${quote}`);
    if (feature && !content.includes(feature)) return;
    const matchedTerms = tokens.filter(token => content.includes(token));
    if (!matchedTerms.length) return;
    const score = (content.includes(exact) ? 100 : 0) + matchedTerms.reduce((sum, token) => sum + token.length * 2, 0)
      + (normalize(title).includes(exact) ? 30 : 0);
    hits.push({ id, source, title, score, matchedTerms, evidence, relatedKeys: keys });
  }
  for (const section of prd?.sections ?? []) {
    add(section.id, "prd", (section.headingPath ?? [section.heading]).join(" / "), section.evidence,
      [section.needKey, section.endpointKey].filter((key): key is string => Boolean(key)));
  }
  for (const record of demo?.sourceRecords ?? []) {
    if (record.type !== "demo" || !record.snippet) continue;
    const lines = record.snippet.split(/\r?\n/), start = Number(/^L(\d+)/.exec(record.loc)?.[1] ?? 1);
    const matching = lines.map((line, i) => tokens.some(token => normalize(line).includes(token)) ? i : -1).filter(i => i >= 0);
    const windows: [number, number][] = [];
    for (const line of matching) {
      const left = Math.max(0, line - 2), right = Math.min(lines.length - 1, line + 2);
      const previous = windows.at(-1);
      if (previous && left <= previous[1] && right - previous[0] < 12) previous[1] = right;
      else windows.push([left, right]);
    }
    for (const [left, right] of windows) {
      const evidence = { type: "demo" as const, file: record.file, loc: lineLoc(start + left, start + right),
        snippet: lines.slice(left, right + 1).join("\n") };
      const relatedKeys = [...(demo?.requests ?? []).filter(item => item.file === record.file &&
        Number(/^L(\d+)/.exec(item.evidence.loc)?.[1]) >= start + left &&
        Number(/^L(\d+)/.exec(item.evidence.loc)?.[1]) <= start + right).map(item => item.key),
      ...(demo?.interactions ?? []).filter(item => item.file === record.file &&
        Number(/^L(\d+)/.exec(item.evidence.loc)?.[1]) >= start + left &&
        Number(/^L(\d+)/.exec(item.evidence.loc)?.[1]) <= start + right).map(item => item.id)];
      add(`${record.file}:${evidence.loc}`, "demo", record.file, evidence, relatedKeys);
    }
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const page = hits.slice(options.offset, options.offset + options.limit);
  return { hits: page, total: hits.length, nextOffset: options.offset + page.length < hits.length ? options.offset + page.length : null,
    interpretation: "lexical-evidence-only" as const };
}
