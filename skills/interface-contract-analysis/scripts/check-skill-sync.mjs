#!/usr/bin/env node
// 校验 skill 文档与代码实现的规则码、引用文件是否同步，防止双份维护漂移。
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const skillRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(skillRoot, "..", "..");
const qualityFile = path.join(repoRoot, "packages/contract-builder/src/quality.ts");
const codesDoc = path.join(skillRoot, "references/quality-codes.md");
const skillFile = path.join(skillRoot, "SKILL.md");
const referencesDir = path.join(skillRoot, "references");
const problems = [];

const source = await readFile(qualityFile, "utf8");
const enumBlock = /code:\s*z\.enum\(\[([\s\S]*?)\]\)/.exec(source);
if (!enumBlock) problems.push(`无法在 ${path.relative(repoRoot, qualityFile)} 中定位 code 枚举`);
const implemented = new Set([...(enumBlock?.[1] ?? "").matchAll(/"([A-Z][A-Z_]+)"/g)].map(m => m[1]));

const doc = await readFile(codesDoc, "utf8");
const currentSection = doc.split(/^## 预登记/m)[0] ?? doc;
const documented = new Set([...currentSection.matchAll(/^### ([A-Z][A-Z_]+)$/gm)].map(m => m[1]));

if (!implemented.size) problems.push("未从代码中解析到任何质量码");
if (!documented.size) problems.push("quality-codes.md 未解析到任何现行质量码");
for (const code of implemented) if (!documented.has(code)) problems.push(`代码已实现但文档缺失: ${code}`);
for (const code of documented) if (!implemented.has(code)) problems.push(`文档声明为现行但代码未实现: ${code}`);

const skill = await readFile(skillFile, "utf8");
const referenced = new Set([...skill.matchAll(/references\/([a-z0-9-]+\.md)/g)].map(m => m[1]));
for (const file of referenced) {
  try { await readFile(path.join(referencesDir, file), "utf8"); }
  catch { problems.push(`SKILL.md 引用了不存在的文件: references/${file}`); }
}
for (const file of await readdir(referencesDir)) {
  if (file.endsWith(".md") && !referenced.has(file)) problems.push(`references/${file} 未在 SKILL.md 加载表中登记`);
}

if (problems.length) {
  console.error(JSON.stringify({ ok: false, problems }, null, 2));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ ok: true, implemented: implemented.size, documented: documented.size, references: referenced.size }));
}
