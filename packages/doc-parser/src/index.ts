import path from "node:path";
import { contractSchema } from "@req2spec/schema";
import { AnalysisError, MAX_FILE_BYTES, readPublicTextUrl, readTextFile, sha256 } from "@req2spec/analysis-core";
import { apiDocInputSchema, apiDocResultSchema, baseContract, finishAudit, ParseContext, type ApiDocInput } from "./models.js";
import { readStructured } from "./document.js";
import { parseOpenApi } from "./openapi.js";
import { htmlBlocks, markdownBlocks, parseTables } from "./tables.js";

export { apiDocInputSchema, apiDocResultSchema, auditSchema, sourceSchema } from "./models.js";
export type { ApiDocInput, AuditIssue } from "./models.js";
export { readStructured } from "./document.js";

async function readSource(source: ApiDocInput["source"], fallback: string) {
  if ("text" in source) return { text: source.text, document: source.fileName ?? fallback };
  if ("path" in source) {
    const name = path.basename(source.path);
    return { text: await readTextFile(source.path), document: /^[A-Za-z0-9_.-]+$/.test(name) ? name : fallback };
  }
  return { text: await readPublicTextUrl(source.url), document: fallback };
}

export async function ingestApiDoc(input: ApiDocInput) {
  const parsed = apiDocInputSchema.parse(input);
  const source = await readSource(parsed.source, "api-document");
  if (Buffer.byteLength(source.text) > MAX_FILE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "API document exceeds the 2 MiB limit");
  if ("path" in parsed.source && /\.(?:docx?|pdf|png|jpe?g)$/i.test(parsed.source.path)) {
    throw new AnalysisError("UNSUPPORTED_INPUT", "Binary documents/screenshots require a UTF-8 Markdown/HTML/OpenAPI export");
  }
  const rawSource = parsed.openapiSource ? await readSource(parsed.openapiSource, "openapi-source") : undefined;
  const explicitSpec = rawSource ? readStructured(rawSource.text, rawSource.document) : undefined;
  if (rawSource && !explicitSpec) throw new AnalysisError("UNSUPPORTED_INPUT", "openapiSource must be a raw OpenAPI/Swagger JSON or YAML document");
  const originalSpec = explicitSpec ? undefined : readStructured(source.text, source.document);
  const html = /^\s*<(?:!doctype|html|div|section|article|h[1-6]|table|p|main|script)\b/i.test(source.text);
  const blocks = explicitSpec || originalSpec ? undefined : html ? htmlBlocks(source.text) : markdownBlocks(source.text);
  const spec = explicitSpec ?? originalSpec ?? blocks?.specs[0];
  const hash = rawSource ? sha256(JSON.stringify([source.text, rawSource.text])) : sha256(source.text);
  const document = rawSource?.document ?? source.document;
  const ctx = new ParseContext(document, spec ?? {});
  const contract = baseContract(parsed.project, hash, parsed.generatedAt);
  let format: "openapi3" | "swagger2" | "showdoc-html" | "generic-html" | "markdown";
  let tier: "L1" | "L2" | "L3";
  if (spec) {
    format = parseOpenApi(contract, ctx); tier = "L1";
    if (!originalSpec) contract.extensions = { ...contract.extensions, "x-showdoc-source": source.document };
    if ((blocks?.specs.length ?? 0) > 1) ctx.issue("MULTIPLE_EMBEDDED_SPECS", "Multiple embedded specifications found; only the first was selected", "L1");
  } else {
    ({ format, tier } = parseTables(contract, ctx, blocks!.blocks, html, blocks!.showdoc));
  }
  const result = finishAudit(contract, ctx, format, tier);
  contractSchema.parse(result.contract);
  if (Buffer.byteLength(JSON.stringify(result)) > 24 * 1024 * 1024) throw new AnalysisError("INPUT_TOO_LARGE", "Expanded contract/audit exceeds the output safety limit");
  return apiDocResultSchema.parse(result);
}
