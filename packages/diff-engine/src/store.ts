import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AnalysisError, readTextFile, sha256 } from "@req2spec/analysis-core";
import { checkBudget, compare, confirmInputSchema, digest, mappingDataSchema, mappingResultSchema, routeKey, stable,
  type Mapping, type MappingData } from "./models.js";
import { flatten, validatePair } from "./fields.js";
import { namingConforms } from "./match.js";

const directoryPath = (directory?: string) => path.resolve(directory ?? ".req2spec/mappings");
const emptyData = (project: string): MappingData => ({ mappingVersion: "0.1", project, entries: [] });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
async function safeDirectory(directory: string, create: boolean) {
  const root = path.parse(directory).root;
  let current = root;
  for (const part of path.relative(root, directory).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Mapping directory must not contain symlinks or non-directory components");
    } catch (error) { if (!missing(error)) throw error; }
  }
  if (create) {
    await mkdir(directory, { recursive: true });
    await safeDirectory(directory, false);
  }
}
function storePath(project: string, directory?: string) {
  const folder = directoryPath(directory);
  const file = path.resolve(folder, `${sha256(project).slice(7)}.json`);
  if (path.dirname(file) !== folder) throw new AnalysisError("INVALID_INPUT", "Invalid mapping store target");
  return { folder, file };
}
export async function readMappings(project: string, directory?: string): Promise<{ data: MappingData; revision: string }> {
  const { folder, file } = storePath(project, directory);
  try {
    await safeDirectory(folder, false);
    let data: MappingData;
    try {
      await lstat(file);
      const raw = JSON.parse(await readTextFile(file));
      checkBudget(raw);
      data = mappingDataSchema.parse(raw);
      if (data.project !== project) throw new Error();
      validateEntries(data.entries.map(entry => entry.mapping));
    } catch (error) {
      if (missing(error)) data = emptyData(project);
      else if (error instanceof AnalysisError) throw error;
      else throw new AnalysisError("INVALID_INPUT", "Mapping store is invalid; repair it before continuing");
    }
    return { data, revision: digest(data) };
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError("INPUT_NOT_FOUND", "Unable to read mapping store");
  }
}
export function mappingKey(mapping: Mapping) {
  return `${mapping.kind}:${routeKey(mapping.frontend)}:${mapping.kind === "field" ? `${mapping.direction}:${mapping.frontendPath}` : ""}`;
}
function validateEntries(entries: Mapping[]) {
  const fronts = new Set<string>();
  const backs = new Set<string>();
  const endpoints = new Map<string, string>();
  const reverseEndpoints = new Map<string, string>();
  for (const entry of entries) {
    if (entry.frontend.method !== entry.backend.method) throw new AnalysisError("INVALID_INPUT", "Endpoint mappings cannot change the HTTP method");
    const front = mappingKey(entry);
    const back = `${entry.kind}:${routeKey(entry.backend)}:${entry.kind === "field" ? `${entry.direction}:${entry.backendPath}` : ""}`;
    if (fronts.has(front) || backs.has(back)) throw new AnalysisError("INVALID_INPUT", "Mappings must be one-to-one within their project and endpoint scope");
    fronts.add(front); backs.add(back);
    const pair = endpoints.get(routeKey(entry.frontend));
    if (pair && pair !== routeKey(entry.backend)) throw new AnalysisError("INVALID_INPUT", "Mappings for one frontend endpoint must use the same backend endpoint");
    endpoints.set(routeKey(entry.frontend), routeKey(entry.backend));
    const reverse = reverseEndpoints.get(routeKey(entry.backend));
    if (reverse && reverse !== routeKey(entry.frontend)) throw new AnalysisError("INVALID_INPUT", "Backend endpoint mappings must also be one-to-one");
    reverseEndpoints.set(routeKey(entry.backend), routeKey(entry.frontend));
  }
}
export async function confirmMapping(input: unknown) {
  checkBudget(input);
  const parsed = confirmInputSchema.parse(input);
  const pair = validatePair(parsed.frontend, parsed.backend);
  const project = pair.frontend.meta.project;
  if (parsed.namingStyle && (parsed.namingStyle === "preserve" ||
    pair.backend.conventions.namingStyle !== "preserve" && pair.backend.conventions.namingStyle !== parsed.namingStyle ||
    pair.backend.endpoints.some(endpoint => (["request", "response"] as const).some(direction =>
      flatten(endpoint, direction).some(node => !namingConforms(node.field.name, parsed.namingStyle!)))))) {
    throw new AnalysisError("INVALID_INPUT", "Approved naming style must describe the actual backend field convention");
  }
  validateEntries(parsed.confirmations);
  for (const mapping of parsed.confirmations) {
    const front = pair.frontend.endpoints.find(endpoint => routeKey(endpoint) === routeKey(mapping.frontend));
    const back = pair.backend.endpoints.find(endpoint => routeKey(endpoint) === routeKey(mapping.backend));
    if (!front || !back) throw new AnalysisError("INVALID_INPUT", "Confirmed endpoint must exist in the supplied contracts");
    if (mapping.frontend.method !== mapping.backend.method) throw new AnalysisError("INVALID_INPUT", "Endpoint mappings cannot change the HTTP method");
    if (mapping.kind === "field") {
      const f = flatten(front, mapping.direction).find(node => node.path === mapping.frontendPath);
      const b = flatten(back, mapping.direction).find(node => node.path === mapping.backendPath);
      if (!f || !b) throw new AnalysisError("INVALID_INPUT", "Confirmed field paths must exist in the supplied endpoint and direction");
      if (mapping.conversion) {
        const source = mapping.direction === "request" ? f : b;
        const target = mapping.direction === "request" ? b : f;
        if (source.field.type !== mapping.conversion.from || target.field.type !== mapping.conversion.to ||
          source.field.type === target.field.type) throw new AnalysisError("INVALID_INPUT", "Conversion must describe the actual directional scalar type mismatch");
      }
    }
  }
  const { folder, file } = storePath(project, parsed.mappingDirectory);
  let lock: Awaited<ReturnType<typeof open>> | undefined;
  let temporary: string | undefined;
  try {
    await safeDirectory(folder, true);
    for (let attempt = 0; attempt < 100; attempt++) {
      try { lock = await open(`${file}.lock`, "wx", 0o600); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        await delay(50);
      }
    }
    if (!lock) throw new AnalysisError("INVALID_INPUT", "Mapping store is busy; retry after the current writer completes");
    const current = await readMappings(project, parsed.mappingDirectory);
    if (parsed.expectedRevision && parsed.expectedRevision !== current.revision) throw new AnalysisError("INVALID_INPUT", "Mapping revision changed; reload the diff before confirming");
    const merged = new Map(current.data.entries.map(entry => [mappingKey(entry.mapping), entry]));
    for (const mapping of parsed.confirmations) {
      const previous = merged.get(mappingKey(mapping));
      if (previous && stable(previous.mapping) !== stable(mapping)) throw new AnalysisError("INVALID_INPUT", "An existing confirmation conflicts; do not silently overwrite it");
      if (!previous) merged.set(mappingKey(mapping), { mapping, confirmedBy: parsed.confirmedBy, reason: parsed.reason });
    }
    const data = mappingDataSchema.parse({ ...current.data, ...(parsed.namingStyle ? { namingStyle: parsed.namingStyle } : {}),
      entries: [...merged.values()].sort((a, b) => compare(mappingKey(a.mapping), mappingKey(b.mapping))) });
    validateEntries(data.entries.map(entry => entry.mapping));
    const revision = digest(data);
    const changed = revision !== current.revision;
    if (changed) {
      const bytes = `${stable(data)}\n`;
      if (Buffer.byteLength(bytes) > 2 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Mapping store exceeds the 2 MiB limit");
      await safeDirectory(folder, false);
      temporary = `${file}.${randomUUID()}.tmp`;
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
      try {
        const stat = await lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new AnalysisError("UNSUPPORTED_INPUT", "Mapping target must be a regular non-symlink file");
      } catch (error) { if (!missing(error)) throw error; }
      await rename(temporary, file);
      temporary = undefined;
    }
    return mappingResultSchema.parse({ project, revision, entryCount: data.entries.length, changed });
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError("INVALID_INPUT", "Unable to persist the confirmed mappings");
  } finally {
    if (temporary) await unlink(temporary).catch(() => {});
    if (lock) { await lock.close(); await unlink(`${file}.lock`).catch(() => {}); }
  }
}
