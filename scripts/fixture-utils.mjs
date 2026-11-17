import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export const sha256 = bytes => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

export async function hashDemo(directory) {
  const files = [];
  async function walk(folder) {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) files.push(absolute);
      else throw new Error("Fixture demo must not contain symbolic links");
    }
  }
  await walk(directory);
  files.sort((a, b) => {
    const left = path.relative(directory, a).replaceAll("\\", "/");
    const right = path.relative(directory, b).replaceAll("\\", "/");
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const hash = createHash("sha256");
  for (const file of files) {
    const name = path.relative(directory, file).replaceAll("\\", "/");
    const bytes = await readFile(file);
    hash.update(`${Buffer.byteLength(name)}:${name}:${bytes.length}:`);
    hash.update(bytes);
  }
  return `sha256:${hash.digest("hex")}`;
}

export async function verifyEvidence(root, evidence) {
  if (evidence.type === "api-doc") return;
  const file = evidence.file ?? "prd.md";
  const target = path.resolve(root, file);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`Evidence escapes case: ${file}`);
  const source = await readFile(target, "utf8");
  const location = /^L(\d+)(?:-(\d+))?$/.exec(evidence.loc);
  if (!location) throw new Error(`Fixture evidence must use line locations: ${file}:${evidence.loc}`);
  const first = Number(location[1]);
  const last = Number(location[2] ?? first);
  const lines = source.trimEnd().split(/\r?\n/);
  if (first < 1 || last < first || last > lines.length) throw new Error(`Invalid line range: ${file}:${evidence.loc}`);
  const excerpt = lines.slice(first - 1, last).join("\n");
  const quote = evidence.type === "prd" ? evidence.quote : evidence.snippet;
  if (quote !== undefined && !excerpt.includes(quote)) throw new Error(`Evidence text not found: ${file}:${evidence.loc}`);
}

export function* allFields(fields) {
  for (const field of fields) {
    yield field;
    if (field.type === "object") yield* allFields(field.children);
    if (field.type === "array") yield* allFields([field.items]);
    if (field.type === "union") yield* allFields(field.variants);
  }
}
