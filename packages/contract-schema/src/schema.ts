import { z } from "zod";

export const CONTRACT_VERSION = "0.1" as const;
export const ROLES = ["submit", "display", "filter", "pagination", "state", "auth"] as const;
export const SOURCES = [
  "prd", "demo-type", "demo-mock", "demo-binding", "convention", "api-doc",
] as const;
export const FIELD_TYPES = [
  "string", "int", "number", "boolean", "object", "array", "union", "unknown",
] as const;
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

const text = z.string().trim().min(1);
const confidence = z.number().min(0).max(1);
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const extensions = z.record(z.string().regex(/^x-/), z.json());
const codeLocation = z.string().regex(/^L[1-9]\d*(?:-[1-9]\d*)?$/);
const relativeFile = z.string().min(1).regex(/^(?![A-Za-z]:)(?![/\\])(?!.*(?:^|[/\\])\.\.(?:[/\\]|$)).+$/);
export const roleSchema = z.enum(ROLES);
export const sourceSchema = z.enum(SOURCES);

export const evidenceSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("prd"), quote: text, loc: text, file: relativeFile.optional(),
  }),
  z.strictObject({
    type: z.literal("demo"), file: relativeFile, loc: codeLocation, snippet: text.optional(),
  }),
  z.strictObject({
    type: z.literal("api-doc"), document: text, loc: text, quote: text.optional(),
  }),
  z.strictObject({
    type: z.literal("image"),
    file: relativeFile,
    // Line range inside the bound transcript; images themselves have no line numbers.
    loc: codeLocation,
    imageRef: hash,
    region: z.strictObject({
      x: z.number().int().nonnegative(), y: z.number().int().nonnegative(),
      w: z.number().int().positive(), h: z.number().int().positive(),
    }).optional(),
    quote: text,
  }),
]);

export const usageSchema = z.strictObject({
  screen: text,
  component: relativeFile,
  loc: codeLocation,
  role: roleSchema,
});

const fieldBase = z.strictObject({
  name: z.string().regex(/^(?:[A-Za-z_][A-Za-z0-9_-]*|\$item|\$variant)$/),
  required: z.boolean(),
  nullable: z.boolean(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
  example: z.json().optional(),
  desc: z.string(),
  role: roleSchema,
  usedAt: z.array(text),
  source: sourceSchema,
  evidence: evidenceSchema,
  confidence,
  location: z.enum(["path", "query", "body", "header", "cookie"]).optional(),
  parseConfidence: z.enum(["high", "medium", "low"]).optional(),
  extensions: extensions.optional(),
});

type FieldBase = z.infer<typeof fieldBase>;
export type Field =
  | (FieldBase & { type: "string" | "int" | "number" | "boolean" | "unknown" })
  | (FieldBase & { type: "object"; children: Field[] })
  | (FieldBase & { type: "array"; items: Field })
  | (FieldBase & { type: "union"; variants: Field[] });

// Each recursive node carries provenance; array/union nodes are not untraced loopholes.
export const fieldSchema: z.ZodType<Field> = z.lazy(() => z.discriminatedUnion("type", [
  fieldBase.extend({ type: z.enum(["string", "int", "number", "boolean", "unknown"]) }),
  fieldBase.extend({ type: z.literal("object"), children: z.array(fieldSchema) }),
  fieldBase.extend({ type: z.literal("array"), items: fieldSchema }),
  fieldBase.extend({ type: z.literal("union"), variants: z.array(fieldSchema).min(2) }),
]));

export const endpointSchema = z.strictObject({
  id: z.string().regex(/^EP-\d{3,}$/),
  name: text,
  scene: text,
  method: z.enum(HTTP_METHODS),
  path: z.string().regex(/^\/[^?#\s]*$/),
  pathConfidence: confidence,
  usage: z.array(usageSchema),
  evidence: z.array(evidenceSchema).min(1),
  request: z.strictObject({ fields: z.array(fieldSchema) }),
  response: z.strictObject({ fields: z.array(fieldSchema), envelope: z.boolean() }),
  states: z.array(z.enum(["loading", "empty", "error", "success"])),
  frontendAssumptions: z.array(text),
  openQuestions: z.array(text),
  parseConfidence: z.enum(["high", "medium", "low"]).optional(),
  extensions: extensions.optional(),
});

const metaBase = {
  project: text,
  generatedAt: z.iso.datetime({ offset: true }),
};

export const contractStructureSchema = z.strictObject({
  contractVersion: z.literal(CONTRACT_VERSION),
  meta: z.discriminatedUnion("side", [
    z.strictObject({
      ...metaBase, side: z.literal("frontend"), prdHash: hash, demoHash: hash.optional(),
    }),
    z.strictObject({
      ...metaBase, side: z.literal("backend"), apiDocHash: hash,
      prdHash: hash.optional(), demoHash: hash.optional(),
    }),
  ]),
  conventions: z.strictObject({
    namingStyle: z.enum(["snake_case", "camelCase", "PascalCase", "kebab-case", "preserve"]),
    envelope: z.record(text, z.enum(FIELD_TYPES)),
    pagination: z.record(text, z.enum(FIELD_TYPES)),
    auth: text,
    timeFormat: text,
    extensions: extensions.optional(),
  }),
  endpoints: z.array(endpointSchema),
  openQuestions: z.array(text),
  extensions: extensions.optional(),
});

export type Contract = z.infer<typeof contractStructureSchema>;

export const contractSchema = contractStructureSchema.superRefine((contract, ctx) => {
  const fail = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const ids = new Set<string>();
  const routes = new Set<string>();

  function checkFields(fields: Field[], path: (string | number)[], direction: "request" | "response") {
    const names = new Set<string>();
    fields.forEach((field, index) => {
      const at = [...path, index];
      if (field.name.startsWith("$")) fail([...at, "name"], "Reserved names only belong to array items/union variants");
      if (direction === "request" && path.length > 4 && field.location !== undefined) {
        fail([...at, "location"], "Request location belongs to a top-level parameter");
      }
      // Request namespaces may contain the same key in query and body.
      const key = direction === "request" && path.length === 4
        ? `${field.location ?? "body"}:${field.name}` : field.name;
      if (names.has(key)) fail([...at, "name"], `Duplicate field: ${key}`);
      names.add(key);
      checkField(field, at, direction);
    });
  }

  function checkField(field: Field, at: (string | number)[], direction: "request" | "response") {
    const frontend = contract.meta.side === "frontend";
    if (frontend && field.usedAt.length === 0 &&
      !(field.source === "prd" && field.evidence.type === "prd" && field.extensions?.["x-prd-only"] === true) &&
      !(field.extensions?.["x-option-query"] === true && field.evidence.type === "prd") &&
      !(field.extensions?.["x-unified-envelope"] === true) &&
      !(field.extensions?.["x-business-supplement"] === true && field.extensions?.["x-usage-inferred"] === true &&
        field.confidence <= 0.65 && field.evidence.type === "demo" && Boolean(field.evidence.snippet?.trim()))) {
      fail([...at, "usedAt"], "Frontend fields require actual usage or an explicit evidence-backed requirement");
    }
    if (frontend && field.desc.trim().length === 0) fail([...at, "desc"], "Frontend fields require a description");
    if (frontend && field.evidence.type === "api-doc") {
      fail([...at, "evidence"], "Frontend fields require PRD or demo evidence");
    }
    if (!frontend && (field.source !== "api-doc" || field.evidence.type !== "api-doc")) {
      fail([...at, "evidence"], "Backend fields require api-doc source and evidence");
    }
    if (field.source === "prd" && field.evidence.type !== "prd") {
      fail([...at, "evidence"], "PRD source requires PRD evidence");
    }
    if (field.source.startsWith("demo-") && field.evidence.type !== "demo") {
      fail([...at, "evidence"], "Demo source requires demo evidence");
    }
    if (field.source === "api-doc" && field.evidence.type !== "api-doc") {
      fail([...at, "evidence"], "API documentation source requires api-doc evidence");
    }
    if (field.evidence.type === "demo") {
      const range = /^L(\d+)-(\d+)$/.exec(field.evidence.loc);
      if (range && Number(range[1]) > Number(range[2])) {
        fail([...at, "evidence", "loc"], "Line range must be ascending");
      }
    }
    if (direction === "response" && field.location !== undefined) {
      fail([...at, "location"], "Response fields cannot have a request location");
    }
    if (field.location === "path" && (!field.required || field.nullable)) {
      fail([...at, "location"], "Path parameters must be required and non-nullable");
    }
    const values = new Set(field.enum.map(value => JSON.stringify(value)));
    if (values.size !== field.enum.length) fail([...at, "enum"], "Enum values must be unique");
    field.enum.forEach((value, index) => {
      const valid = value === null ? field.nullable
        : field.type === "unknown" || field.type === "union"
          || (field.type === "int" ? typeof value === "number" && Number.isInteger(value)
            : field.type === "number" ? typeof value === "number"
              : typeof value === field.type);
      if (!valid) fail([...at, "enum", index], "Enum value does not match type/nullable");
    });
    if (field.type === "object") checkFields(field.children, [...at, "children"], direction);
    if (field.type === "array") {
      if (field.items.name !== "$item") fail([...at, "items", "name"], "Array item name must be $item");
      checkField(field.items, [...at, "items"], direction);
    }
    if (field.type === "union") field.variants.forEach((variant, index) => {
      if (variant.name !== "$variant") fail([...at, "variants", index, "name"], "Union variant name must be $variant");
      checkField(variant, [...at, "variants", index], direction);
    });
  }

  contract.endpoints.forEach((endpoint, index) => {
    const at = ["endpoints", index];
    if (ids.has(endpoint.id)) fail([...at, "id"], "Duplicate endpoint ID");
    ids.add(endpoint.id);
    const route = `${endpoint.method} ${endpoint.path}`;
    if (routes.has(route)) fail([...at, "path"], "Duplicate endpoint method/path");
    routes.add(route);
    if (contract.meta.side === "frontend" && endpoint.usage.length === 0 &&
      !(endpoint.extensions?.["x-prd-only"] === true && endpoint.evidence.some(item => item.type === "prd"))) {
      fail([...at, "usage"], "Frontend endpoints require a usage location");
    }
    if (contract.meta.side === "backend" && endpoint.evidence.some(e => e.type !== "api-doc")) {
      fail([...at, "evidence"], "Backend endpoints require api-doc evidence");
    }
    for (const direction of ["request", "response"] as const) {
      checkFields(endpoint[direction].fields, [...at, direction, "fields"], direction);
    }
    endpoint.usage.forEach((usage, usageIndex) => {
      const range = /^L(\d+)-(\d+)$/.exec(usage.loc);
      if (range && Number(range[1]) > Number(range[2])) {
        fail([...at, "usage", usageIndex, "loc"], "Line range must be ascending");
      }
    });
  });
});

export function exportContractJsonSchema() {
  return {
    ...z.toJSONSchema(contractStructureSchema, { target: "draft-2020-12" }),
    $id: "urn:req2spec:schema:0.1",
    title: "Interface Contract v0.1",
    description: "Structural schema. Use contractSchema for provenance, uniqueness and semantic checks.",
  };
}
