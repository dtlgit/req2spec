import { parseDocument } from "yaml";
import { AnalysisError, MAX_FILE_BYTES } from "@req2spec/analysis-core";
import { object, type Json, type RecordJson } from "./models.js";

export function checkTree(value: unknown) {
  let nodes = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number) {
    if (++nodes > 100_000 || depth > 80) throw new AnalysisError("INPUT_TOO_LARGE", "Document exceeds the structural depth/node limit");
    if (typeof node === "number" && !Number.isFinite(node)) throw new AnalysisError("INVALID_INPUT", "Document contains a non-JSON numeric value");
    if (node && typeof node === "object") {
      if (active.has(node)) throw new AnalysisError("INVALID_INPUT", "YAML alias cycles are not supported");
      active.add(node);
      Object.values(node).forEach(child => visit(child, depth + 1));
      active.delete(node);
    } else if (!["string", "number", "boolean", "undefined"].includes(typeof node) && node !== null) {
      throw new AnalysisError("INVALID_INPUT", "Document must contain JSON-compatible values");
    }
  }
  visit(value, 0);
}

export function readStructured(text: string, fileName = ""): RecordJson | undefined {
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "API document exceeds the 2 MiB limit");
  const structuredFile = /\.(?:json|ya?ml)$/i.test(fileName);
  if (!structuredFile && /^\s*(?:`{3,}|~{3,})/m.test(text)) return undefined;
  const json = /^\s*(?:\{|\[\s*(?:[{"\[\]\d-]|true\b|false\b|null\b))/.test(text);
  const candidate = json || /^\s*(?:openapi|swagger)\s*:/m.test(text) || structuredFile;
  if (!candidate) return undefined;
  let data: Json;
  try {
    if (json) data = JSON.parse(text);
    else {
      const doc = parseDocument(text, { uniqueKeys: true, version: "1.2" });
      if (doc.errors.length) throw new Error();
      data = doc.toJS({ maxAliasCount: 20 }) as Json;
    }
  } catch { throw new AnalysisError("INVALID_INPUT", "Unable to parse API JSON/YAML document"); }
  checkTree(data);
  const result = object(data);
  if (!Object.hasOwn(result, "openapi") && !Object.hasOwn(result, "swagger")) {
    throw new AnalysisError("UNSUPPORTED_INPUT", "Structured API document lacks an openapi or swagger version marker");
  }
  return result;
}
