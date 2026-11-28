#!/usr/bin/env node
// 校验质量码规范（AGENT.md）与代码实现同步，并守住"规范只写在 AGENT.md/README.md"的收敛约定。
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const skillRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(skillRoot, "..", "..");
const qualityFile = path.join(repoRoot, "packages/contract-builder/src/quality.ts");
const specFile = path.join(repoRoot, "AGENT.md");
const skillFile = path.join(skillRoot, "SKILL.md");
const problems = [];

const source = await readFile(qualityFile, "utf8");
const enumBlock = /code:\s*z\.enum\(\[([\s\S]*?)\]\)/.exec(source);
if (!enumBlock) problems.push(`无法在 ${path.relative(repoRoot, qualityFile)} 中定位 code 枚举`);
const implemented = new Set([...(enumBlock?.[1] ?? "").matchAll(/"([A-Z][A-Z_]+)"/g)].map(m => m[1]));

const spec = await readFile(specFile, "utf8");
const section = /^## 质量码$([\s\S]*?)(?=^## )/m.exec(spec);
if (!section) problems.push("AGENT.md 缺少 `## 质量码` 章节");
const documented = new Set([...(section?.[1] ?? "").matchAll(/^- `([A-Z][A-Z_]+)`/gm)].map(m => m[1]));

if (!implemented.size) problems.push("未从代码中解析到任何质量码");
if (!documented.size) problems.push("AGENT.md 未解析到任何质量码");
for (const code of implemented) if (!documented.has(code)) problems.push(`代码已实现但 AGENT.md 缺失: ${code}`);
for (const code of documented) if (!implemented.has(code)) problems.push(`AGENT.md 声明为现行但代码未实现: ${code}`);

const skill = await readFile(skillFile, "utf8");
if (/references\//.test(skill)) problems.push("SKILL.md 仍在引用 references/，规范应只指向 AGENT.md");

if (problems.length) {
  console.error(JSON.stringify({ ok: false, problems }, null, 2));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ ok: true, implemented: implemented.size, documented: documented.size }));
}
