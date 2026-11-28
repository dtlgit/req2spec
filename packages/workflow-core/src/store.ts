import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AnalysisError } from "@req2spec/analysis-core";
import { CONTRACT_BUILDER_VERSION } from "@req2spec/contract-builder";
import { DEMO_PARSER_VERSION } from "@req2spec/demo-parser";
import { IMAGE_PARSER_VERSION, REQUIREMENT_PARSER_VERSION } from "@req2spec/prd-parser";
import { checkBudget, digest, stable } from "@req2spec/diff-engine";
import type { z } from "zod";

export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
export async function safeDirectory(directory: string, create = false) {
  const absolute = path.resolve(directory);
  let current = path.parse(absolute).root;
  for (const part of path.relative(current, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "State/output directory must not contain symlinks");
    } catch (error) { if (!missing(error)) throw error; }
  }
  if (create) { await mkdir(absolute, { recursive: true }); await safeDirectory(absolute); }
  return absolute;
}
export async function readState(file: string): Promise<unknown | undefined> {
  await safeDirectory(path.dirname(file));
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "State target must be a regular non-symlink file");
    if (stat.size > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "State file exceeds safety limit");
    const bytes = await readFile(file);
    if (bytes.length > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "State file exceeds safety limit");
    const result: unknown = JSON.parse(bytes.toString("utf8"));
    checkBudget(result);
    return result;
  } catch (error) { if (missing(error)) return undefined; throw error; }
}
export async function atomicWrite(file: string, text: string) {
  if (Buffer.byteLength(text) > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Output exceeds safety limit");
  await safeDirectory(path.dirname(file), true);
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Output target must be a regular non-symlink file");
  } catch (error) { if (!missing(error)) throw error; }
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(text); await handle.sync(); await handle.close();
    // Virus scanners and indexers can briefly lock the fresh file on Windows; retry the swap.
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, file); break; }
      catch (error) {
        if (attempt >= 2 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await delay(20 * (attempt + 1));
      }
    }
  } finally { await handle.close().catch(() => {}); await unlink(temporary).catch(() => {}); }
}
export async function locked<T>(file: string, operation: () => Promise<T>) {
  await safeDirectory(path.dirname(file), true);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { handle = await open(`${file}.lock`, "wx", 0o600); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; await delay(50); }
  }
  if (!handle) throw new AnalysisError("INVALID_INPUT", "Local state is busy; retry after its writer completes");
  try { return await operation(); }
  finally { await handle.close(); await unlink(`${file}.lock`).catch(() => {}); }
}
export function projectFile(directory: string, project: string, kind: string) {
  return path.join(path.resolve(directory), kind, `${digest(project).slice(7)}.json`);
}
// Cache identity follows the version of every stage it can hold: bumping a parser or the
// builder invalidates old entries instead of silently reusing stale analysis.
const CACHE_VERSION = ["0.1.0", REQUIREMENT_PARSER_VERSION, IMAGE_PARSER_VERSION, DEMO_PARSER_VERSION,
  CONTRACT_BUILDER_VERSION].join("+");
export class ContentCache {
  hits: string[] = [];
  misses: string[] = [];
  constructor(readonly directory: string) {}
  async get<T>(stage: string, input: unknown, schema: z.ZodType<T>, compute: () => Promise<T> | T): Promise<T> {
    checkBudget(input);
    const key = digest({ version: CACHE_VERSION, stage, input });
    const file = path.join(path.resolve(this.directory), "cache", key.slice(7) + ".json");
    return locked(file, async () => {
      let stored: unknown;
      try { stored = await readState(file); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      if (stored && typeof stored === "object") {
        const record = stored as { key?: string; checksum?: string; value?: unknown };
        const parsed = schema.safeParse(record.value);
        if (record.key === key && parsed.success && record.checksum === digest(record.value)) {
          this.hits.push(stage); return parsed.data;
        }
      }
      this.misses.push(stage);
      const result = schema.parse(await compute());
      checkBudget(result);
      await atomicWrite(file, stable({ key, checksum: digest(result), value: result }) + "\n");
      return result;
    });
  }
}
