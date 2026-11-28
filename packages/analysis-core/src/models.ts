import { z } from "zod";
import { evidenceSchema, HTTP_METHODS, roleSchema, sourceSchema, usageSchema } from "@req2spec/schema";

const text = z.string().min(1);
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const operationSchema = z.enum(["create", "delete", "update", "read", "import", "export", "upload", "download", "auth", "action"]);
export type Operation = z.infer<typeof operationSchema>;
export const uiContextSchema = z.strictObject({
  label: text.optional(),
  page: text.optional(),
  container: text.optional(),
  containerControl: text.optional(),
  boundary: text.optional(),
  control: text.optional(),
  operation: operationSchema.optional(),
});
export const observationSchema = z.strictObject({
  scope: text,
  path: z.array(z.string().regex(/^(?:[A-Za-z_][A-Za-z0-9_-]*|\$item)$/)).min(1),
  type: z.enum(["string", "int", "number", "boolean", "object", "array", "unknown"]),
  required: z.boolean().nullable(),
  nullable: z.boolean(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
  example: z.json().optional(),
  desc: z.string(),
  role: roleSchema,
  source: sourceSchema,
  evidence: evidenceSchema,
  confidence: z.number().min(0).max(1),
  usage: z.array(usageSchema),
  direction: z.enum(["request", "response", "unknown"]),
  location: z.enum(["path", "query", "body", "header", "cookie"]).optional(),
  context: uiContextSchema.optional(),
  usageInferred: z.boolean().optional(),
});
export type Observation = z.infer<typeof observationSchema>;

// Body formats are deliberately limited to these four media types; `none` means a query-only request.
export const requestFormatSchema = z.strictObject({
  encoding: z.enum(["json", "urlencoded", "multipart", "xml", "unknown", "none"]),
  contentType: text.optional(),
  evidence: evidenceSchema,
});
export type RequestFormat = z.infer<typeof requestFormatSchema>;

export const requestHintSchema = z.strictObject({
  key: text,
  name: text,
  method: z.enum(HTTP_METHODS),
  path: z.string().regex(/^\/[^?#\s]*$/),
  file: text,
  screen: text,
  inputScopes: z.array(text),
  inputBindings: z.array(z.strictObject({
    scope: text, path: z.array(text), location: observationSchema.shape.location,
  })).optional(),
  responseScopes: z.array(text),
  evidence: evidenceSchema,
  operation: operationSchema.optional(),
  requestFormat: requestFormatSchema.optional(),
});
export type RequestHint = z.infer<typeof requestHintSchema>;

export const sectionSchema = z.strictObject({
  id: text,
  heading: text,
  category: z.enum(["flow", "screen", "entity", "query", "action", "request", "response", "validation", "exception", "unknown"]),
  evidence: evidenceSchema,
  text: z.string(),
  endpointKey: text.optional(),
  needKey: text.optional(),
  headingPath: z.array(text).optional(),
});
export const frontendScenarioSchema = z.strictObject({
  id: text, page: text, description: text, evidence: evidenceSchema,
});
export const uiOptionSchema = z.strictObject({
  label: text,
  selected: z.boolean().nullable(),
});
export const uiGroupSchema = z.strictObject({
  id: text,
  label: text,
  container: text.optional(),
  page: text.optional(),
  sectionId: text.optional(),
  control: z.enum(["checkbox", "radio", "select", "text", "unknown"]),
  multiple: z.boolean(),
  options: z.array(uiOptionSchema).default([]),
  optionCount: z.number().int().positive().optional(),
  evidence: evidenceSchema,
});
export const uiModelSchema = z.strictObject({
  version: z.literal("0.1"),
  shape: z.enum(["collection", "form", "list", "unknown"]),
  containers: z.array(text).default([]),
  groups: z.array(uiGroupSchema).default([]),
  reason: text,
});
export type UiGroup = z.infer<typeof uiGroupSchema>;
export type UiModel = z.infer<typeof uiModelSchema>;
export const prdAnalysisSchema = z.strictObject({
  analysisVersion: z.literal("0.1"),
  hash,
  document: text,
  sections: z.array(sectionSchema),
  fields: z.array(observationSchema),
  endpoints: z.array(requestHintSchema),
  needs: z.array(z.strictObject({
    key: text, name: text, operation: operationSchema, evidence: evidenceSchema,
    context: uiContextSchema.optional(), trigger: text.optional(),
  })).optional(),
  unknowns: z.array(text),
  frontendScenarios: z.array(frontendScenarioSchema).optional().describe("Requirement-origin frontend scenarios, not confirmed API calls. Resolve each as API, frontend-only or pending through businessAnalysis."),
  uiModel: uiModelSchema.optional().describe("Controls, groups and current selections read from any requirement source, including an image transcript. It describes the screen to render, not a confirmed API boundary."),
  sourceDocuments: z.array(z.strictObject({
    file: text, format: z.enum(["text", "markdown", "docx", "xlsx", "image-transcript"]), hash,
    text: z.string(),
    locations: z.array(z.strictObject({ loc: text, sourceLoc: text })),
    derivedFrom: z.strictObject({ imageRef: hash, hash }).optional(),
  })).optional().describe("Normalized source text and original paragraph/table/cell locations. L references are normalized text lines, not binary file line numbers. image-transcript entries are Agent transcripts bound to a registered image."),
  imageSources: z.array(z.strictObject({
    ref: hash, file: text, format: z.enum(["png", "jpeg", "webp"]),
    bytes: z.number().int().positive(), width: z.number().int().positive(), height: z.number().int().positive(),
    sourcePath: text.optional(),
    transcript: z.strictObject({ hash, text: z.string() }).optional(),
  })).optional().describe("Registered requirement images. Registration never contains recognized text; a transcript is a second-hand source and caps coverage at candidate."),
});
export type PrdAnalysis = z.infer<typeof prdAnalysisSchema>;

export const interactionSchema = z.strictObject({
  id: text, file: text, screen: text, label: text, handler: z.string(), event: text,
  operation: operationSchema.optional(),
  disposition: z.enum(["frontend-only", "pending"]),
  reason: text, evidence: evidenceSchema,
  requestKeys: z.array(text).optional(),
  requestEvidence: z.array(evidenceSchema).optional(),
});
export type Interaction = z.infer<typeof interactionSchema>;

export const demoAnalysisSchema = z.strictObject({
  analysisVersion: z.literal("0.1"),
  hash,
  frameworks: z.array(z.strictObject({
    name: z.enum(["vue3", "html", "react", "unknown"]),
    supported: z.boolean(),
    evidence: z.array(text),
  })),
  files: z.array(text),
  components: z.array(z.strictObject({ file: text, screen: text, imports: z.array(text) })),
  routes: z.array(z.strictObject({ path: text, component: text, evidence: evidenceSchema })),
  fields: z.array(observationSchema),
  requests: z.array(requestHintSchema),
  sourceRecords: z.array(evidenceSchema).optional().describe("Original Demo source snapshot for evidence-bound semantic analysis, including code not recognized by static rules."),
  interactions: z.array(interactionSchema).optional(),
  inventory: z.array(z.strictObject({
    file: text, status: z.enum(["analyzed", "unsupported", "ignored"]), reason: text,
  })).optional(),
  unknowns: z.array(text),
});
export type DemoAnalysis = z.infer<typeof demoAnalysisSchema>;

export const businessFieldSchema = observationSchema.extend({
  design: z.strictObject({
    sourceLabel: text,
    reason: text,
  }).optional().describe("Proposed technical name/structure based on a quoted business concept. sourceLabel must occur in evidence; this is a design proposal, not an observed wire field. Preserve established naming; prefer camelCase for new JSON fields."),
});
export type BusinessField = z.infer<typeof businessFieldSchema>;

// A settings/caliber panel whose options come from the server needs one request-free query.
// The shape is declared here so the builder can keep it out of the report-query request contract.
export const optionQuerySchema = z.strictObject({
  name: text,
  method: z.enum(HTTP_METHODS).default("GET"),
  path: z.string().regex(/^\/[^?#\s]*$/),
  resourceType: text.default("caliber"),
  responseContainer: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]*$/).default("list"),
  envelope: z.boolean().default(true),
  groups: z.array(z.strictObject({
    label: text,
    scopeCode: text,
    hasMore: z.boolean().default(false),
    options: z.array(z.strictObject({
      label: text,
      value: text,
    })).min(1).max(64),
  })).min(1).max(64),
}).describe("Request-free option query for a configuration panel. Group and option labels must match the current uiModel or the requirement's quoted evidence; values and scope codes are explicit design proposals, never inferred from the screenshot.");
export type OptionQuery = z.infer<typeof optionQuerySchema>;

export const businessAnalysisSchema = z.strictObject({
  prdHash: hash, demoHash: hash.optional(),
  requirements: z.array(z.strictObject({
    id: text, name: text, operation: operationSchema.optional(),
    disposition: z.enum(["api", "frontend-only", "pending"]),
    reason: text, evidence: z.array(evidenceSchema).min(1),
    targets: z.array(text).default([]).describe("PRD section IDs, frontend scenario IDs, need keys, METHOD /path keys or Demo interaction IDs. Bind unstructured requirements directly; empty means a separate requirement."),
    frontend: z.strictObject({
      page: text, trigger: text, outcome: text,
      preconditions: z.array(text).default([]), failures: z.array(text).default([]),
    }).optional().describe("Evidence-bound frontend purpose and interaction, not a claimed Demo event or confirmed call chain. Include only source-supported behavior."),
    optionQuery: optionQuerySchema.optional().describe("Use for a settings/caliber panel that renders server-provided options. It models one GET with no request parameters and a response list of {query_name, resource_type, options[], has_more}. Do not add request fields or report-query parameters to this requirement; the apply action's report query is a separate requirement and needs result-area evidence."),
    dataNeeds: z.array(z.strictObject({
      id: text, label: text, direction: z.enum(["request", "response"]),
      fieldPaths: z.array(observationSchema.shape.path).default([]),
      evidence: evidenceSchema,
      sourceGap: text.optional().describe("Set only when the source does not show this data, for example only a filter panel was captured and the result area is absent. Empty fieldPaths with sourceGap records an explicit source gap instead of forcing invented fields; strict publication remains blocked until the gap is resolved."),
    })).max(1000).optional().describe("Evidence-bound UI data obligations mapped to full field paths, with $item for array items. For dynamic tables cover headers, unique column keys, formatting and row/summary/sort correspondence, not just rows. Empty fieldPaths explicitly records a missing design. Audited against the final contract; this is not a recall guarantee."),
    fields: z.array(businessFieldSchema).default([]).describe("Full nested request/response fields and examples. Existing names need literal evidence; new English technical names need design.sourceLabel/reason and remain proposals. Include objects, $item and every child field; examples alone do not model nested parameters for backend alignment. Check dynamic headers/column identity, row/summary/sort keys, units/precision, paging, applied settings, permissions and states where supported. No invented usage."),
  })).max(1000),
}).describe("Agent-supplied semantic interpretation bound to the current source hashes. Evidence is checked against ingested source records; it is not human confirmation.");
export type BusinessAnalysis = z.infer<typeof businessAnalysisSchema>;

export class AnalysisError extends Error {
  constructor(public readonly errorCode: "INVALID_INPUT" | "INPUT_NOT_FOUND" | "INPUT_TOO_LARGE" | "UNSUPPORTED_INPUT" | "NETWORK_ERROR", message: string) {
    super(message);
    this.name = "AnalysisError";
  }
}
