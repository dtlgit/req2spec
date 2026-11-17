import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ingestApiDoc, apiDocResultSchema } from "../packages/doc-parser/src/index.js";
import { contractSchema, fieldSchema, type Field } from "../packages/contract-schema/src/index.js";
import { sha256 } from "../packages/analysis-core/src/index.js";

const sourcePath = (name: string) => path.resolve("fixtures/stage-3", name);
const parse = (doc: unknown) => ingestApiDoc({ project: "unit-test", source: { text: JSON.stringify(doc) } });
const spec = (schema: unknown, extra: Record<string, unknown> = {}) => ({
  openapi: "3.1.0", paths: { "/test": { post: { requestBody: { content: { "application/json": { schema } } },
    responses: { "200": { description: "OK", content: { "application/json": { schema } } } } } } }, ...extra,
});
const find = (fields: Field[], name: string) => {
  const result = fields.find(field => field.name === name);
  expect(result, name).toBeDefined();
  return result!;
};
function leaves(fields: Field[], prefix = ""): string[] {
  return fields.flatMap(field => {
    const at = prefix + field.name;
    return field.type === "object" ? leaves(field.children, at + ".")
      : field.type === "array" ? leaves([field.items], at + "[]")
        : field.type === "union" ? field.variants.flatMap((variant, index) => leaves([variant], `${at}|${index}.`)) : [at];
  });
}

describe("stage 3 synthetic format references", () => {
  it.each([
    ["openapi.yaml", "openapi3", "L1", 2], ["swagger.json", "swagger2", "L1", 1],
    ["showdoc.html", "showdoc-html", "L2", 1], ["generic.md", "markdown", "L3", 1],
  ])("normalizes %s with legal backend provenance and byte-stable results", async (file, format, tier, count) => {
    const input = { project: "synthetic", source: { path: sourcePath(file as string) } };
    const first = await ingestApiDoc(input);
    const second = await ingestApiDoc(input);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(contractSchema.safeParse(first.contract).success).toBe(true);
    expect(apiDocResultSchema.safeParse(first).success).toBe(true);
    expect(first.audit).toMatchObject({ format, tier, summary: { endpoints: count } });
    expect(first.contract.meta).toMatchObject({ side: "backend", generatedAt: "1970-01-01T00:00:00Z",
      apiDocHash: sha256(await readFile(sourcePath(file as string), "utf8")) });
    expect(first.auditMarkdown).toContain("后端契约审计报告");
    function evidence(field: Field) {
      expect(field.source).toBe("api-doc"); expect(field.evidence.type).toBe("api-doc");
      expect(field.evidence.loc).toBeTruthy();
      if (tier === "L3") expect(field.parseConfidence).toBe("low");
      if (tier !== "L1") expect(field.evidence.loc).toMatch(/^L\d+$/);
      if (field.type === "object") field.children.forEach(evidence);
      if (field.type === "array") evidence(field.items);
      if (field.type === "union") field.variants.forEach(evidence);
    }
    first.contract.endpoints.forEach(endpoint => {
      endpoint.request.fields.forEach(evidence); endpoint.response.fields.forEach(evidence);
    });
  });
  it("preserves refs, allOf, enum/null semantics, path/query locations and every status schema", async () => {
    const { contract, audit } = await ingestApiDoc({ project: "rewards", source: { path: sourcePath("openapi.yaml") } });
    const get = contract.endpoints[0]!;
    expect(get.path).toBe("/rewards/{id}");
    expect(get.request.fields.map(field => [field.name, field.location, field.required])).toEqual([["id", "path", true], ["page", "query", false]]);
    expect(leaves(get.response.fields)).toEqual(["code", "message", "data[]$item.id", "data[]$item.state", "data[]$item.note", "total"]);
    const data = find(get.response.fields, "data");
    expect(data.type).toBe("array");
    if (data.type !== "array" || data.items.type !== "object") throw new Error();
    const note = find(data.items.children, "note");
    expect(note).toMatchObject({ type: "string", nullable: true, enum: ["ready", null] });
    expect(note.extensions?.["x-null-semantics"]).toBe("null means no note");
    expect(note.evidence.loc).toBe("#/components/schemas/Reward/properties/note");
    expect(find(data.items.children, "state").extensions?.["x-state-enums"]).toEqual({ pending: "Can claim", claimed: "Already claimed" });
    expect(get.response.envelope).toBe(true);
    const responses = get.extensions?.["x-responses"] as unknown as { status: string; root: Field }[];
    expect(responses.map(response => response.status)).toEqual(["200", "400"]);
    expect(responses[1]!.root).toMatchObject({ type: "object", children: [{ name: "error", type: "string" }] });
    responses.forEach(response => expect(fieldSchema.safeParse(response.root).success).toBe(true));
    const post = contract.endpoints[1]!;
    expect(post.request.fields.map(field => field.name)).toEqual(["id", "choice", "password"]);
    expect(find(post.request.fields, "choice")).toMatchObject({ type: "union", required: true, variants: [{ type: "int" }, { type: "string" }] });
    expect(post.extensions?.["x-body-required"]).toBe(true);
    expect(audit.issues.some(issue => issue.code === "BLANK_DESCRIPTION" && issue.fieldPath?.includes("note"))).toBe(true);
    expect(contract.conventions).toMatchObject({ namingStyle: "preserve", pagination: { page: "int", total: "int" }, timeFormat: "ISO-8601" });
  });
  it("maps Swagger nested arrays without losing constraints or basePath", async () => {
    const { contract } = await ingestApiDoc({ project: "swagger", source: { path: sourcePath("swagger.json") } });
    const endpoint = contract.endpoints[0]!;
    expect(endpoint.path).toBe("/v1/reservations");
    expect(leaves(endpoint.request.fields)).toEqual(["user_id", "remark", "slots[]$item.date", "slots[]$item.count"]);
    expect(find(endpoint.response.fields, "remark").nullable).toBe(true);
    const slots = find(endpoint.request.fields, "slots");
    if (slots.type !== "array" || slots.items.type !== "object") throw new Error();
    expect(find(slots.items.children, "date")).toMatchObject({ required: true, extensions: { "x-schema": { format: "date" } } });
  });
  it("maps fixed ShowDoc table columns, defaults, nesting and semantic tables", async () => {
    const { contract } = await ingestApiDoc({ project: "showdoc", source: { path: sourcePath("showdoc.html") } });
    const endpoint = contract.endpoints[0]!;
    expect(endpoint).toMatchObject({ method: "POST", path: "/activity/sign", parseConfidence: "medium" });
    expect(find(endpoint.request.fields, "channel")).toMatchObject({ location: "body", enum: ["web", "app"],
      extensions: { "x-schema": { default: "web" } } });
    const data = find(endpoint.response.fields, "data");
    if (data.type !== "object") throw new Error();
    expect(data.children.map(field => field.name)).toEqual(["reward_id", "tags"]);
    expect(find(data.children, "tags")).toMatchObject({ type: "array", items: { type: "string" } });
    expect(endpoint.extensions?.["x-error-codes"]).toBeDefined();
    expect(endpoint.extensions?.["x-null-semantics"]).toBeDefined();
    expect(leaves(endpoint.request.fields)).toEqual(["sign_date", "channel"]);
    expect(leaves(endpoint.response.fields)).toEqual(["code", "data.reward_id", "data.tags[]$item"]);
  });
  it("marks generic exports and empty descriptions for manual review", async () => {
    const { contract, audit } = await ingestApiDoc({ project: "generic", source: { path: sourcePath("generic.md") } });
    expect(contract.endpoints[0]?.parseConfidence).toBe("low");
    expect(leaves(contract.endpoints[0]!.response.fields)).toContain("list[]$item.title");
    expect(audit.summary.blankDescriptions).toBeGreaterThan(0);
    expect(audit.summary.lowConfidenceEndpoints).toBe(1);
    expect(audit.issues.map(issue => issue.code)).toContain("GENERIC_TABLE_FALLBACK");
  });
  it.each([
    ["openapi3", "openapi.yaml"], ["swagger2", "swagger.json"], ["showdoc", "showdoc.html"], ["generic", "generic.md"],
  ])("matches the reproducible %s contract and audit examples", async (name, file) => {
    const result = await ingestApiDoc({ project: `synthetic-${name}`, source: { path: sourcePath(file) }, generatedAt: "2026-11-03T12:00:00+08:00" });
    const folder = path.resolve("examples/stage-3", name);
    expect(await readFile(path.join(folder, "contract.json"), "utf8")).toBe(JSON.stringify(result.contract, null, 2) + "\n");
    expect(await readFile(path.join(folder, "audit.json"), "utf8")).toBe(JSON.stringify(result.audit, null, 2) + "\n");
    expect(await readFile(path.join(folder, "audit.md"), "utf8")).toBe(result.auditMarkdown);
  });
});

describe("OpenAPI expansion and loss boundaries", () => {
  it("expands local JSON pointers with escaped and URI-encoded names", async () => {
    const { contract } = await parse(spec({ $ref: "#/components/schemas/A~1B~0C" },
      { components: { schemas: { "A/B~C": { type: "object", properties: { value: { type: "boolean" } } } } } }));
    expect(contract.endpoints[0]!.response.fields[0]).toMatchObject({ name: "value", type: "boolean" });
  });
  it.each(["#/components/schemas/Missing", "file:///secret.json", "https://127.0.0.1/schema"])("retains unresolved ref %s without reading it", async ref => {
    const result = await parse(spec({ $ref: ref }));
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ type: "unknown", extensions: { "x-schema": { $ref: ref } } });
    expect(result.audit.summary.errors).toBeGreaterThan(0);
    expect(result.contract.endpoints[0]!.parseConfidence).toBe("low");
  });
  it("stops recursive refs at an audited unknown field, not a stack overflow", async () => {
    const result = await parse(spec({ $ref: "#/components/schemas/Node" },
      { components: { schemas: { Node: { type: "object", properties: { next: { $ref: "#/components/schemas/Node" } } } } } }));
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ name: "next", type: "unknown" });
    expect(result.audit.issues.map(issue => issue.code)).toContain("CIRCULAR_REFERENCE");
  });
  it("merges disjoint allOf properties and required-only branches", async () => {
    const result = await parse(spec({ allOf: [
      { type: "object", properties: { id: { type: "integer" } } },
      { required: ["id"] },
      { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
    ] }));
    expect(result.contract.endpoints[0]!.response.fields.map(field => [field.name, field.required])).toEqual([["id", true], ["title", true]]);
  });
  it("does not reinterpret incompatible allOf as oneOf or discard the conflicting branches", async () => {
    const result = await parse(spec({ allOf: [
      { type: "object", properties: { id: { type: "integer" } } },
      { type: "object", properties: { id: { type: "string" } } },
    ] }));
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ name: "id", type: "unknown", parseConfidence: "low" });
    expect(result.audit.issues.map(issue => issue.code)).toContain("ALLOF_CONFLICT");
  });
  it("recursively intersects overlapping objects without losing nested requiredness or siblings", async () => {
    const result = await parse(spec({ required: ["data"], allOf: [
      { type: "object", properties: { data: { type: "object", properties: { id: { type: "integer" } } } } },
      { type: "object", properties: { data: { type: "object", properties: { title: { type: "string" }, id: { type: "integer" } }, required: ["id", "title"] } } },
    ] }));
    const data = result.contract.endpoints[0]!.response.fields[0]!;
    expect(data).toMatchObject({ name: "data", type: "object", required: true });
    if (data.type !== "object") throw new Error();
    expect(data.children.map(field => [field.name, field.required])).toEqual([["id", true], ["title", true]]);
    expect(result.audit.issues.map(issue => issue.code)).not.toContain("ALLOF_CONFLICT");
  });
  it("treats reference sibling constraints as an intersection and preserves source pointers", async () => {
    const result = await parse(spec({ $ref: "#/components/schemas/Base", properties: { title: { type: "string" } }, required: ["id", "title"] },
      { components: { schemas: { Base: { type: "object", properties: { id: { type: "integer" } } } } } }));
    const response = result.contract.endpoints[0]!.response.fields;
    expect(response.map(field => [field.name, field.type, field.required])).toEqual([["id", "int", true], ["title", "string", true]]);
    expect(response[0]!.evidence.loc).toBe("#/components/schemas/Base/properties/id");
    expect(response[1]!.evidence.loc).toContain("/responses/200/content/application~1json/schema/properties/title");
  });
  it("narrows a scalar reference with an enum constraint rather than replacing its type", async () => {
    const result = await parse(spec({ $ref: "#/components/schemas/State", enum: ["ready"] },
      { components: { schemas: { State: { type: "string", enum: ["ready", "done"] } } } }));
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ type: "string", enum: ["ready"] });
  });
  it("intersects sibling properties and requiredness throughout a reference alias chain", async () => {
    const result = await parse(spec({ $ref: "#/components/schemas/Alias" },
      { components: { schemas: {
        Base: { type: "object", properties: { id: { type: "integer" } } },
        Alias: { $ref: "#/components/schemas/Base", properties: { title: { type: "string" } }, required: ["id", "title"] },
      } } }));
    const fields = result.contract.endpoints[0]!.response.fields;
    expect(fields.map(field => [field.name, field.type, field.required])).toEqual([["id", "int", true], ["title", "string", true]]);
    expect(fields.map(field => field.evidence.loc)).toEqual(["#/components/schemas/Base/properties/id", "#/components/schemas/Alias/properties/title"]);
    expect(result.audit.issues.map(issue => issue.code)).not.toContain("ALLOF_CONFLICT");
  });
  it("narrows enums through several aliases without losing the referenced scalar type", async () => {
    const result = await parse(spec({ $ref: "#/components/schemas/Alias", enum: ["ready"] },
      { components: { schemas: {
        Base: { type: "string", enum: ["ready", "done", "cancelled"] },
        Alias: { $ref: "#/components/schemas/Base", enum: ["ready", "done"] },
      } } }));
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ type: "string", enum: ["ready"] });
  });
  it("preserves anyOf/type unions, additionalProperties and readOnly/writeOnly directionality", async () => {
    const result = await parse(spec({ type: "object", additionalProperties: { type: "integer" }, properties: {
      union: { anyOf: [{ type: "string" }, { type: "integer" }] },
      scalar: { type: ["string", "integer", "null"], enum: ["A", 2, null] },
      onlyRequest: { type: "string", writeOnly: true }, onlyResponse: { type: "integer", readOnly: true },
    } }));
    const endpoint = result.contract.endpoints[0]!;
    expect(endpoint.request.fields.map(field => field.name)).toEqual(["union", "scalar", "onlyRequest"]);
    expect(endpoint.response.fields.map(field => field.name)).toEqual(["union", "scalar", "onlyResponse"]);
    expect(find(endpoint.response.fields, "scalar")).toMatchObject({ type: "union", nullable: true, enum: ["A", 2, null] });
    expect(result.audit.issues.map(issue => issue.code)).not.toContain("INVALID_ENUM");
    const root = (endpoint.extensions?.["x-responses"] as unknown as { root: Field }[])[0]!.root;
    expect(root.extensions?.["x-schema"]).toMatchObject({ additionalProperties: { type: "integer" } });
  });
  it.each([{ type: "string" }, { type: "array", items: { type: "integer" } }])("represents nonobject root bodies and responses explicitly", async schema => {
    const result = await parse(spec(schema));
    expect(result.contract.endpoints[0]!.request.fields[0]).toMatchObject({ name: "_body", location: "body", extensions: { "x-root-value": true } });
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ name: "_response", extensions: { "x-root-value": true } });
  });
  it("preserves non-JSON media and no-content responses without substituting error fields", async () => {
    const result = await parse({ openapi: "3.0.3", paths: { "/file": { get: { responses: {
      "204": { description: "Empty" },
      "400": { description: "Error", content: { "text/plain": { schema: { type: "string" } } } },
    } } } } });
    expect(result.contract.endpoints[0]!.response.fields).toEqual([]);
    expect(result.contract.endpoints[0]!.extensions?.["x-primary-response"]).toEqual({ status: "204", mediaType: "" });
  });
  it("applies operation parameter overrides while retaining query/body namespaces", async () => {
    const result = await parse({ openapi: "3.0.3", paths: { "/test": {
      parameters: [{ in: "query", name: "id", schema: { type: "integer" } }],
      post: { parameters: [{ in: "query", name: "id", schema: { type: "string" } }],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { id: { type: "integer" } } } } } },
        responses: { "200": { description: "OK" } } },
    } } });
    expect(result.contract.endpoints[0]!.request.fields.map(field => [field.name, field.type, field.location])).toEqual([["id", "string", "query"], ["id", "int", "body"]]);
  });
  it("retains multiple request and response media schemas and audits alternate-only blank fields", async () => {
    const result = await parse({ openapi: "3.0.3", paths: { "/test": { post: {
      requestBody: { content: {
        "text/plain": { schema: { type: "string" } },
        "application/json": { schema: { type: "object", properties: { jsonInput: { type: "boolean" } } } },
      } },
      responses: { "200": { description: "OK", content: {
        "text/plain": { schema: { type: "string" } },
        "application/json": { schema: { type: "object", properties: { value: { type: "integer", description: "Result" } } } },
      } }, "400": { description: "Error", content: { "application/json": { schema: { type: "object", properties: { reason: { type: "string" } } } } } } },
    } } } });
    const endpoint = result.contract.endpoints[0]!;
    expect(endpoint.request.fields[0]!.name).toBe("jsonInput");
    expect(endpoint.response.fields[0]!.name).toBe("value");
    expect(endpoint.extensions?.["x-request-bodies"]).toHaveLength(2);
    expect(endpoint.extensions?.["x-responses"]).toHaveLength(3);
    expect(result.audit.issues.some(issue => issue.code === "BLANK_DESCRIPTION" && issue.loc.includes("/400/") && issue.fieldPath?.includes("reason"))).toBe(true);
  });
  it("maps Swagger formData and top-level security without executing anything", async () => {
    const result = await parse({ swagger: "2.0", paths: { "/form": { post: {
      parameters: [{ name: "count", in: "formData", type: "integer", required: true, description: "Count" },
        { name: "X-Token", in: "header", type: "string", description: "Token" }],
      responses: { "200": { description: "OK", schema: { type: "boolean" } } },
    } } }, securityDefinitions: { token: { type: "apiKey", name: "X-Token", in: "header" } } });
    expect(result.contract.endpoints[0]!.request.fields.map(field => [field.name, field.type, field.location])).toEqual([["count", "int", "body"], ["X-Token", "string", "header"]]);
    expect(result.contract.extensions?.["x-security-schemes"]).toMatchObject({ token: { name: "X-Token" } });
  });
  it("preserves Swagger inherited and overridden media types and service addresses", async () => {
    const operation = {
      parameters: [{ name: "body", in: "body", schema: { type: "string" } }],
      responses: { "200": { description: "OK", schema: { type: "string" } } },
    };
    const result = await parse({ swagger: "2.0", host: "api.example.com", schemes: ["https"],
      consumes: ["text/plain", "application/json"], produces: ["application/xml", "application/json"],
      paths: { "/inherited": { post: operation }, "/override": { post: {
        ...operation, consumes: ["application/xml"], produces: ["text/plain"],
      } } } });
    const [inherited, overridden] = result.contract.endpoints;
    expect(inherited!.extensions?.["x-request-bodies"]).toMatchObject([{ mediaType: "application/json" }, { mediaType: "text/plain" }]);
    expect(inherited!.extensions?.["x-responses"]).toMatchObject([{ mediaType: "application/json" }, { mediaType: "application/xml" }]);
    expect(inherited!.extensions?.["x-primary-response"]).toEqual({ status: "200", mediaType: "application/json" });
    expect(overridden!.extensions?.["x-request-bodies"]).toMatchObject([{ mediaType: "application/xml" }]);
    expect(overridden!.extensions?.["x-primary-response"]).toEqual({ status: "200", mediaType: "text/plain" });
    expect(result.contract.extensions).toMatchObject({ "x-swagger-host": "api.example.com", "x-swagger-schemes": ["https"] });
  });
  it("retains Swagger schemas when explicit media lists are empty instead of silently dropping them", async () => {
    const result = await parse({ swagger: "2.0", consumes: [], produces: [], paths: { "/empty-media": { post: {
      parameters: [{ name: "body", in: "body", schema: { type: "integer" } }],
      responses: { "200": { description: "OK", schema: { type: "string" } } },
    } } } });
    expect(result.contract.endpoints[0]!.request.fields[0]).toMatchObject({ type: "int" });
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ type: "string" });
    expect(result.contract.endpoints[0]!.extensions?.["x-primary-response"]).toEqual({ status: "200", mediaType: "" });
    expect(result.audit.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(["MISSING_BODY_MEDIA", "MISSING_RESPONSE_MEDIA"]));
  });
  it("returns audited output for malformed duplicate parameters instead of an internal contract error", async () => {
    const result = await parse({ openapi: "3.0.3", paths: { "/test": { get: {
      parameters: [{ name: "q", in: "query", schema: { type: "integer" } }, { name: "q", in: "query", schema: { type: "string" } }],
      responses: { "200": { description: "OK" } },
    } } } });
    expect(result.contract.endpoints[0]!.request.fields).toHaveLength(1);
    expect(result.audit.issues.map(issue => issue.code)).toContain("DUPLICATE_PARAMETER");
  });
  it("audits invalid enums/names and retains originals instead of silently inventing types", async () => {
    const result = await parse(spec({ type: "object", properties: { value: { type: "integer", enum: ["bad"] }, "中文": { type: "boolean" } } }));
    expect(result.audit.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(["INVALID_ENUM", "UNREPRESENTABLE_NAME"]));
    const root = (result.contract.endpoints[0]!.extensions?.["x-responses"] as unknown as { root: Field }[])[0]!.root;
    expect(root.extensions?.["x-unmapped-properties"]).toEqual({ "中文": { type: "boolean" } });
    expect(result.contract.endpoints[0]!.response.fields[0]?.extensions?.["x-unmapped-enum"]).toEqual(["bad"]);
  });
  it.each([{ enum: [{ id: 1 }] }, { enum: [[1, 2]] }, { const: { id: 1 } }])("retains nonscalar untyped enum constraints without an internal validation error", async schema => {
    const result = await parse(spec(schema));
    expect(contractSchema.safeParse(result.contract).success).toBe(true);
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({
      type: "unknown", enum: [], parseConfidence: "low",
      extensions: { "x-unmapped-enum": "enum" in schema ? schema.enum : [schema.const] },
    });
    expect(result.audit.issues.map(issue => issue.code)).toContain("INVALID_ENUM");
  });
});

describe("ShowDoc fallback and input safety", () => {
  it("prioritizes explicit raw source and embedded OpenAPI over ShowDoc tables", async () => {
    const raw = JSON.stringify(spec({ type: "integer" }));
    const result = await ingestApiDoc({ project: "l1", source: { path: sourcePath("showdoc.html") }, openapiSource: { text: raw } });
    expect(result.audit).toMatchObject({ tier: "L1", format: "openapi3" });
    expect(result.contract.endpoints[0]!.path).toBe("/test");
    const embedded = await ingestApiDoc({ project: "embedded", source: { text: `<html><script type="application/json">${raw}</script></html>` } });
    expect(embedded.audit.tier).toBe("L1");
    const markdown = await ingestApiDoc({ project: "fence", source: { text: "# ShowDoc\n```json\n" + raw + "\n```" } });
    expect(markdown.audit.tier).toBe("L1");
  });
  it("uses the explicit raw specification without first parsing an invalid secondary page", async () => {
    const result = await ingestApiDoc({ project: "explicit-first",
      source: { text: '{"openapi":', fileName: "page.json" },
      openapiSource: { text: JSON.stringify(spec({ type: "boolean" })) } });
    expect(result.audit).toMatchObject({ tier: "L1", format: "openapi3" });
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ type: "boolean" });
  });
  it("extracts fenced YAML specifications without interpreting the enclosing Markdown as YAML", async () => {
    const raw = "openapi: 3.1.0\npaths:\n  /embedded:\n    get:\n      responses:\n        '200':\n          description: OK\n";
    const result = await ingestApiDoc({ project: "yaml-fence", source: { text: "# Export\n```yaml\n" + raw + "```\n" } });
    expect(result.audit).toMatchObject({ tier: "L1", format: "openapi3" });
    expect(result.contract.endpoints[0]!.path).toBe("/embedded");
  });
  it.each(["[TOC]", "[API reference](https://example.com/docs)"])("routes Markdown beginning with %s to table parsing, not JSON parsing", async prefix => {
    const result = await ingestApiDoc({ project: "markdown-prefix", source: { text:
      prefix + "\n\n# GET /test\n## Response\n| name | type |\n|---|---|\n| id | int |" } });
    expect(result.audit).toMatchObject({ tier: "L3", format: "markdown" });
    expect(result.contract.endpoints[0]!.response.fields[0]).toMatchObject({ name: "id", type: "int" });
  });
  it("never creates an endpoint from tables lacking method/path or fields from examples", async () => {
    const result = await ingestApiDoc({ project: "missing", source: { text: "## Response\n| name | type |\n|---|---|\n| id | int |" } });
    expect(result.contract.endpoints).toEqual([]);
    expect(result.audit.issues.map(issue => issue.code)).toContain("MISSING_ENDPOINT_IDENTITY");
    const example = await ingestApiDoc({ project: "sample", source: { text: "# GET /sample\n## Response\n```json\n{\"id\":1}\n```" } });
    expect(example.contract.endpoints[0]!.response.fields).toEqual([]);
    expect(example.audit.issues.map(issue => issue.code)).toContain("EXAMPLE_ONLY_RESPONSE");
  });
  it("retains incompatible table nesting, duplicate fields and unknown requiredness as audit problems", async () => {
    const result = await ingestApiDoc({ project: "table-conflict", source: { text:
      "# POST /test\n## Request Body\n| name | type | description |\n|---|---|---|\n| data | string | data |\n| data.id | integer | nested |\n| data | integer | duplicate |" } });
    expect(result.contract.endpoints[0]!.parseConfidence).toBe("low");
    expect(result.audit.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(["NESTING_CONFLICT", "DUPLICATE_FIELD", "UNKNOWN_REQUIRED"]));
  });
  it("keeps generic HTML low-confidence and infers containers only from explicit dotted paths", async () => {
    const result = await ingestApiDoc({ project: "generic-html", source: { text:
      "<h1>GET /test</h1><h2>Response</h2><table><tr><th>name</th><th>type</th><th>required</th></tr><tr><td>data.id</td><td>integer</td><td>true</td></tr></table>" } });
    expect(result.audit).toMatchObject({ format: "generic-html", tier: "L3" });
    expect(result.audit.issues.map(issue => issue.code)).toContain("IMPLICIT_CONTAINER");
    expect(leaves(result.contract.endpoints[0]!.response.fields)).toEqual(["data.id"]);
  });
  it("recognizes standard ShowDoc Chinese fixed columns without a default column or branded CSS", async () => {
    const result = await ingestApiDoc({ project: "fixed-table", source: { text:
      "<h1>POST /test</h1><h3>请求参数 Body</h3><table><tr><th>参数名</th><th>必选</th><th>类型</th><th>说明</th></tr><tr><td>value</td><td>是</td><td>string</td><td>提交值</td></tr></table>" } });
    expect(result.audit).toMatchObject({ format: "showdoc-html", tier: "L2" });
    expect(result.contract.endpoints[0]!.request.fields[0]).toMatchObject({ name: "value", type: "string", required: true, parseConfidence: "medium" });
  });
  it("associates same-line HTML table issues with each endpoint, not the last matching line", async () => {
    const table = "<h2>Response</h2><table><tr><th>name</th><th>type</th></tr><tr><td>value</td><td>untyped</td></tr></table>";
    const result = await ingestApiDoc({ project: "same-line", source: { text: "<h1>GET /a</h1>" + table + "<h1>GET /b</h1>" + table } });
    expect(result.contract.endpoints).toHaveLength(2);
    expect(result.audit.issues.filter(issue => issue.code === "UNKNOWN_TYPE").map(issue => issue.endpointId)).toEqual(["EP-001", "EP-002"]);
  });
  it.each(["{}", '{"openapi":', "openapi: 3.0.3\nopenapi: 3.0.3", "openapi: 3.0.3\npaths: &p\n  recursive: *p"])("rejects malformed or cyclic structured input %s", async text => {
    await expect(ingestApiDoc({ project: "invalid", source: { text } })).rejects.toMatchObject({ errorCode: expect.stringMatching(/INVALID_INPUT|UNSUPPORTED_INPUT/) });
  });
  it("bounds text bytes, schema expansion and HTML nesting", async () => {
    await expect(ingestApiDoc({ project: "large", source: { text: "中".repeat(800_000) } })).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
    let schema: unknown = { type: "string" };
    for (let index = 0; index < 55; index++) schema = { type: "array", items: schema };
    await expect(parse(spec(schema))).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
    await expect(ingestApiDoc({ project: "deep", source: { text: "<div>".repeat(100) + "x" + "</div>".repeat(100) } })).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
  });
  it("bounds a long reference chain and rejects excessive YAML aliases", async () => {
    const schemas = Object.fromEntries(Array.from({ length: 60 }, (_, index) =>
      [`N${index}`, index === 59 ? { type: "string" } : { $ref: `#/components/schemas/N${index + 1}` }]));
    await expect(parse(spec({ $ref: "#/components/schemas/N0" }, { components: { schemas } }))).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
    const aliases = "openapi: 3.1.0\nbase: &base [1,2,3]\npaths: {}\nmany: [" + "*base,".repeat(100) + "]\n";
    await expect(ingestApiDoc({ project: "aliases", source: { text: aliases } })).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
  });
  it("rejects private URLs, missing files and unsupported versions with safe errors", async () => {
    await expect(ingestApiDoc({ project: "url", source: { url: "http://127.0.0.1/private" } })).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    await expect(ingestApiDoc({ project: "missing", source: { path: sourcePath("missing.json") } })).rejects.toMatchObject({ errorCode: "INPUT_NOT_FOUND" });
    await expect(parse({ openapi: "4.0.0", paths: {} })).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    await expect(parse({ openapi: "3.0.3" })).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
  });
});
