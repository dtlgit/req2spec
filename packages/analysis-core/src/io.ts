import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { AnalysisError } from "./models.js";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_PROJECT_BYTES = 16 * 1024 * 1024;
const ignored = new Set(["node_modules", ".git", "dist", "build", "coverage", ".nuxt", ".output", "vendor", ".req2spec", "req2spec-output"]);
export const sha256 = (bytes: string | Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
export const slash = (file: string) => file.replaceAll("\\", "/");
export const lineLoc = (line: number, end = line) => end === line ? `L${line}` : `L${line}-${end}`;
export const unique = (values: string[]) => [...new Set(values)].sort();

export async function readTextFile(file: string): Promise<string> {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Input must be a regular, non-symlink file");
    if (stat.size > MAX_FILE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "Input file exceeds the 2 MiB limit");
    const bytes = await readFile(file);
    if (bytes.length > MAX_FILE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "Input file exceeds the 2 MiB limit");
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw new AnalysisError("UNSUPPORTED_INPUT", "Input file must contain UTF-8 text"); }
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError("INPUT_NOT_FOUND", "Unable to read a UTF-8 input file");
  }
}

export async function readDemoFiles(directory: string, excludedDirectories: string[] = []) {
  let root: string;
  try {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error();
    root = await realpath(directory);
  } catch {
    throw new AnalysisError("INPUT_NOT_FOUND", "Demo directory does not exist or is not a regular directory");
  }
  const files = new Map<string, string>();
  const inventory: { file: string; status: "ignored"; reason: string }[] = [];
  const excluded = new Set(excludedDirectories.map(directory => path.resolve(directory)));
  const generated = new Set([".req2spec", "req2spec-output"]);
  let total = 0;
  let inspected = 0;
  async function walk(folder: string, depth: number) {
    if (depth > 32) throw new AnalysisError("INPUT_TOO_LARGE", "Demo directory is too deeply nested");
    const entries = await readdir(folder, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      if (++inspected > 10_000) throw new AnalysisError("INPUT_TOO_LARGE", "Demo directory contains too many entries");
      if (entry.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Demo directory must not contain symbolic links");
      if (entry.isDirectory()) {
        const child = path.join(folder, entry.name);
        if (!ignored.has(entry.name) && !excluded.has(child)) await walk(child, depth + 1);
        else if (!generated.has(entry.name) && !excluded.has(child)) inventory.push({
          file: slash(path.relative(root, child)) + "/", status: "ignored", reason: "Excluded dependency or generated directory",
        });
      } else if (entry.isFile() && (/\.(?:vue|[cm]?[jt]sx?|html?|json)$/i.test(entry.name))) {
        const absolute = path.join(folder, entry.name);
        const source = await readTextFile(absolute);
        total += Buffer.byteLength(source);
        if (total > MAX_PROJECT_BYTES || files.size >= 500) throw new AnalysisError("INPUT_TOO_LARGE", "Demo exceeds 500 source files or 16 MiB");
        files.set(slash(path.relative(root, absolute)), source);
      } else if (entry.isFile()) {
        inventory.push({ file: slash(path.relative(root, path.join(folder, entry.name))), status: "ignored", reason: "Outside Vue/JS/TS/HTML/JSON source analysis" });
      }
    }
  }
  await walk(root, 0);
  // Configured output/state paths are excluded even before the first run creates them.
  inventory.push(...[...new Set([...generated].map(name => `${name}/`).concat([...excluded].flatMap(directory => {
    const relative = path.relative(root, directory);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) ||
      generated.has(relative.split(path.sep)[0]!)) return [];
    if ([...excluded].some(other => other !== directory && directory.startsWith(other + path.sep))) return [];
    return [slash(relative) + "/"];
  })))].sort().map(file => ({ file, status: "ignored" as const, reason: "Generated/configured output or state; excluded whether present or absent" })));
  const digest = createHash("sha256");
  for (const [file, source] of [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const bytes = Buffer.from(source);
    digest.update(`${Buffer.byteLength(file)}:${file}:${bytes.length}:`);
    digest.update(bytes);
  }
  return { root, files, inventory, hash: `sha256:${digest.digest("hex")}` };
}
