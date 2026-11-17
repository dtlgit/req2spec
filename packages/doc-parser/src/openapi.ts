import { HTTP_METHODS, type Contract, type Field } from "@req2spec/schema";
import { AnalysisError } from "@req2spec/analysis-core";
import { object, pointer, string, validName, vendor, ParseContext, type Json, type RecordJson } from "./models.js";
import { mapField, resolve, rootFields } from "./schema-mapper.js";

function entries(value: unknown) { return Object.entries(object(value)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0); }
function swaggerMedia(declaration: Json | undefined): string[] {
  if (!Array.isArray(declaration)) return ["application/json"];
  const media = [...new Set(declaration.map(string).filter(Boolean))];
  return media.length ? media : [""];
}
function mediaSchemas(value: RecordJson, swagger: boolean, declaration?: Json): { mediaType: string; schema: Json; locSuffix: string }[] {
  if (swagger) return value.schema !== undefined
    ? swaggerMedia(declaration).map(mediaType => ({ mediaType, schema: value.schema!, locSuffix: "/schema" })) : [];
  return entries(value.content).flatMap(([mediaType, media]) => {
    const content = object(media);
    return content.schema !== undefined ? [{ mediaType, schema: content.schema, locSuffix: pointer("/content", mediaType) + "/schema" }] : [];
  });
}
const jsonFirst = (a: { mediaType: string }, b: { mediaType: string }) =>
  Number(!/^(application\/json|.*\+json)$/.test(a.mediaType)) - Number(!/^(application\/json|.*\+json)$/.test(b.mediaType))
    || (a.mediaType < b.mediaType ? -1 : a.mediaType > b.mediaType ? 1 : 0);
function envelope(fields: Field[], declaration: Json | undefined) {
  if (typeof declaration === "boolean") return declaration;
  if (declaration && typeof declaration === "object") return true;
  return ["code", "data"].every(name => fields.some(field => field.name === name))
    && fields.some(field => ["msg", "message"].includes(field.name));
}

export function parseOpenApi(contract: Contract, ctx: ParseContext): "openapi3" | "swagger2" {
  const doc = ctx.root;
  const swagger = doc.swagger !== undefined;
  if (swagger ? doc.swagger !== "2.0" : !/^3\.(?:0|1)\.\d+$/.test(string(doc.openapi))) {
    throw new AnalysisError("UNSUPPORTED_INPUT", "Supported specification versions are OpenAPI 3.0/3.1 and Swagger 2.0");
  }
  if (!doc.paths || typeof doc.paths !== "object" || Array.isArray(doc.paths)) {
    throw new AnalysisError("INVALID_INPUT", "API specification must contain a paths object");
  }
  contract.extensions = { ...vendor(doc), "x-api-format": swagger ? "swagger2" : "openapi3",
    "x-api-info": object(doc.info), "x-security": doc.security ?? [],
    "x-security-schemes": swagger ? object(doc.securityDefinitions) : object(object(doc.components).securitySchemes),
    "x-servers": doc.servers ?? [], "x-swagger-basePath": doc.basePath ?? "",
    ...(swagger ? { "x-swagger-host": doc.host ?? "", "x-swagger-schemes": doc.schemes ?? [],
      "x-swagger-consumes": doc.consumes ?? [], "x-swagger-produces": doc.produces ?? [] } : {}) };
  const declaredEnvelope = object(doc["x-envelope"]);
  const declaredPagination = object(doc["x-pagination"]);
  for (const [name, value] of Object.entries(declaredEnvelope)) {
    if (["string", "int", "number", "boolean", "object", "array", "union", "unknown"].includes(string(value))) {
      contract.conventions.envelope[name] = value as Field["type"];
    }
  }
  for (const [name, value] of Object.entries(declaredPagination)) {
    if (["string", "int", "number", "boolean", "object", "array", "union", "unknown"].includes(string(value))) {
      contract.conventions.pagination[name] = value as Field["type"];
    }
  }
  contract.conventions.extensions = vendor(doc);
  contract.conventions.timeFormat = string(doc["x-time-format"]) || "unspecified";
  contract.conventions.auth = string(doc["x-auth"]) || (doc.security !== undefined ? JSON.stringify(doc.security) : "unspecified");
  for (const [rawPath, rawItem] of entries(doc.paths)) {
    ctx.endpointId = undefined;
    const itemLoc = pointer("#/paths", rawPath);
    const resolvedItem = resolve(ctx, rawItem, itemLoc);
    const item = resolvedItem.schema;
    if (resolvedItem.unresolved) continue;
    for (const method of HTTP_METHODS) {
      const methodKey = method.toLowerCase();
      if (!Object.hasOwn(item, methodKey)) continue;
      const operation = object(item[methodKey]);
      const loc = pointer(resolvedItem.loc, methodKey);
      ctx.endpointId = `EP-${String(contract.endpoints.length + 1).padStart(3, "0")}`;
      const path = swagger ? `${string(doc.basePath).replace(/\/$/, "")}${rawPath}` : rawPath;
      if (!/^\/[^?#\s]*$/.test(path)) {
        ctx.endpointId = undefined;
        ctx.issue("INVALID_ENDPOINT_PATH", "Endpoint path cannot be represented by contract v0.1", loc, "error");
        continue;
      }
      const extension: RecordJson = { ...vendor(operation),
        "x-operation-id": operation.operationId ?? "", "x-security": operation.security ?? doc.security ?? [],
        "x-response-selection": "lowest explicit 2xx status, JSON media preferred; all variants in x-responses" };
      const consumes = operation.consumes ?? doc.consumes;
      const produces = operation.produces ?? doc.produces;
      if (swagger) {
        extension["x-swagger-consumes"] = consumes ?? [];
        extension["x-swagger-produces"] = produces ?? [];
      }
      const request: Field[] = [];
      const parameters = new Map<string, { value: RecordJson; loc: string }>();
      for (const [values, base] of [[item.parameters, pointer(resolvedItem.loc, "parameters")],
        [operation.parameters, pointer(loc, "parameters")]] as const) {
        if (!Array.isArray(values)) continue;
        const layerKeys = new Set<string>();
        values.forEach((value, index) => {
          const resolved = resolve(ctx, value, pointer(base, String(index)));
          if (resolved.unresolved) return;
          const key = `${string(resolved.schema.in)}:${string(resolved.schema.name)}`;
          if (layerKeys.has(key)) ctx.issue("DUPLICATE_PARAMETER", "Duplicate parameter in the same declaration layer; last declaration selected", resolved.loc, "error");
          layerKeys.add(key);
          parameters.set(key, { value: resolved.schema, loc: resolved.loc });
        });
      }
      const bodyVariants: { mediaType: string; root: Field }[] = [];
      const formData: RecordJson = {};
      for (const { value: parameter, loc: parameterLoc } of parameters.values()) {
        const location = string(parameter.in);
        const name = string(parameter.name);
        if (swagger && location === "body") {
          const root = mapField(ctx, "_body", parameter.schema, parameter.required === true, pointer(parameterLoc, "schema"), "request");
          swaggerMedia(consumes).forEach(mediaType => {
            bodyVariants.push({ mediaType, root });
            if (!mediaType) ctx.issue("MISSING_BODY_MEDIA", "Swagger body declares no consumable media type; schema retained", parameterLoc);
          });
          extension["x-body-required"] = parameter.required === true;
          continue;
        }
        if (swagger && location === "formData") formData[name] = parameter;
        if (!validName(name) || !["path", "query", "header", "cookie", "formData"].includes(location)) {
          ctx.issue("UNSUPPORTED_PARAMETER", "Parameter name or location cannot be represented", parameterLoc, "error");
          const list = Array.isArray(extension["x-unmapped-parameters"]) ? extension["x-unmapped-parameters"] : [];
          extension["x-unmapped-parameters"] = [...list, parameter];
          continue;
        }
        const variants = swagger ? [{ mediaType: "", schema: parameter as Json, locSuffix: "" }]
          : parameter.schema !== undefined ? [{ mediaType: "", schema: parameter.schema, locSuffix: "/schema" }]
            : mediaSchemas(parameter, false).sort(jsonFirst);
        if (variants.length > 1) ctx.issue("MULTIPLE_PARAMETER_MEDIA", "Parameter has multiple media schemas; originals retained", parameterLoc);
        const chosen = variants[0];
        const field = mapField(ctx, name, chosen?.schema ?? {}, location === "path" || parameter.required === true,
          parameterLoc + (chosen?.locSuffix ?? ""), "request");
        field.location = location === "formData" ? "body" : location as NonNullable<Field["location"]>;
        field.desc = string(parameter.description) || field.desc;
        field.extensions = { ...field.extensions, "x-parameter": parameter };
        if (location === "path") {
          if (parameter.required !== true || field.nullable) ctx.issue("PATH_PARAMETER_CONSTRAINT", "Path parameter normalized to required and non-nullable", parameterLoc);
          field.required = true; field.nullable = false; field.enum = field.enum.filter(value => value !== null);
        }
        request.push(field);
      }
      if (Object.keys(formData).length) extension["x-form-data"] = formData;
      if (!swagger && operation.requestBody !== undefined) {
        const body = resolve(ctx, operation.requestBody, pointer(loc, "requestBody"));
        extension["x-request-body"] = body.schema;
        extension["x-body-required"] = body.schema.required === true;
        mediaSchemas(body.schema, false).sort(jsonFirst).forEach(media => {
          bodyVariants.push({ mediaType: media.mediaType, root: mapField(ctx, "_body", media.schema,
            body.schema.required === true, body.loc + media.locSuffix, "request") });
        });
        if (!bodyVariants.length) ctx.issue("MISSING_BODY_SCHEMA", "Request body has no usable schema", body.loc);
      }
      if (bodyVariants.length) {
        bodyVariants.sort(jsonFirst);
        extension["x-request-bodies"] = bodyVariants as unknown as Json;
        request.push(...rootFields(bodyVariants[0]!.root, "request"));
        if (bodyVariants.length > 1) ctx.issue("MULTIPLE_REQUEST_MEDIA", "Request has multiple media schemas; primary view uses JSON first", loc);
      }
      const requestKeys = new Set<string>();
      const uniqueRequest = request.filter(field => {
        const key = `${field.location ?? "body"}:${field.name}`;
        if (requestKeys.has(key)) {
          ctx.issue("DUPLICATE_REQUEST_FIELD", "Conflicting top-level request field retained in extensions", field.evidence.loc, "error");
          extension["x-duplicate-request-fields"] = [
            ...(Array.isArray(extension["x-duplicate-request-fields"]) ? extension["x-duplicate-request-fields"] : []),
            field as unknown as Json,
          ];
          return false;
        }
        requestKeys.add(key);
        return true;
      });
      const responses: { status: string; mediaType: string; root?: Field; description: string; metadata: RecordJson }[] = [];
      for (const [status, value] of entries(operation.responses)) {
        const response = resolve(ctx, value, pointer(pointer(loc, "responses"), status));
        const media = mediaSchemas(response.schema, swagger, produces).sort(jsonFirst);
        if (swagger && media.some(item => !item.mediaType)) ctx.issue("MISSING_RESPONSE_MEDIA", "Swagger response declares no media type; schema retained", response.loc);
        const metadata = Object.fromEntries(Object.entries(response.schema).filter(([key]) => !["schema", "content"].includes(key)));
        if (!media.length) responses.push({ status, mediaType: "", description: string(response.schema.description), metadata });
        media.forEach(item => responses.push({ status, mediaType: item.mediaType, description: string(response.schema.description),
          metadata, root: mapField(ctx, "_response", item.schema, true, response.loc + item.locSuffix, "response") }));
        if (response.unresolved) ctx.issue("UNRESOLVED_RESPONSE", "Response reference prevents field extraction", response.loc, "error");
      }
      extension["x-responses"] = responses as unknown as Json;
      const successes = responses.filter(response => /^2\d\d$|^2XX$/i.test(response.status));
      const candidates = successes.length ? successes : responses;
      if (!successes.length) ctx.issue("NO_SUCCESS_RESPONSE", "No declared 2xx response; fallback is not a confirmed success shape", loc);
      const selectedStatus = candidates[0]?.status;
      const primary = candidates.filter(response => response.status === selectedStatus).sort(jsonFirst)[0];
      extension["x-primary-response"] = primary ? { status: primary.status, mediaType: primary.mediaType } : null;
      if (responses.length > 1) ctx.issue("MULTIPLE_RESPONSES", "Primary response view is partial; all status/media variants are retained in x-responses", loc);
      const responseFields = primary?.root ? rootFields(primary.root, "response") : [];
      if (!responses.length) ctx.issue("MISSING_RESPONSE", "Operation has no documented responses", loc);
      for (const match of path.matchAll(/\{([^{}]+)\}/g)) {
        if (!request.some(field => field.location === "path" && field.name === match[1])) {
          ctx.issue("MISSING_PATH_PARAMETER", `Path placeholder has no documented parameter: ${match[1]}`, loc, "error");
        }
      }
      const errors = ctx.issues.filter(issue => issue.endpointId === ctx.endpointId &&
        ["error"].includes(issue.severity));
      const uncertain = ctx.issues.filter(issue => issue.endpointId === ctx.endpointId &&
        ["CIRCULAR_REFERENCE", "UNKNOWN_TYPE", "ALLOF_CONFLICT", "ALLOF_INTERSECTION", "MISSING_ITEMS", "BOOLEAN_SCHEMA", "TUPLE_SCHEMA"].includes(issue.code));
      contract.endpoints.push({
        id: ctx.endpointId!, name: string(operation.summary) || string(operation.operationId) || `${method} ${path}`,
        scene: Array.isArray(operation.tags) ? operation.tags.map(string).filter(Boolean).join(" / ") || "API" : "API",
        method, path, pathConfidence: 1, usage: [], evidence: [ctx.evidence(loc)],
        request: { fields: uniqueRequest }, response: { fields: responseFields, envelope: envelope(responseFields, operation["x-envelope"] ?? doc["x-envelope"]) },
        states: [], frontendAssumptions: [], openQuestions: [], parseConfidence: errors.length || uncertain.length ? "low" : "high", extensions: extension,
      });
    }
    for (const key of Object.keys(item)) {
      if (["trace"].includes(key)) { ctx.endpointId = undefined; ctx.issue("UNSUPPORTED_HTTP_METHOD", "TRACE is outside contract v0.1 method scope", pointer(itemLoc, key)); }
    }
  }
  ctx.endpointId = undefined;
  if (!contract.endpoints.length) ctx.issue("NO_ENDPOINTS", "No representable API operations found", "#/paths", "error");
  return swagger ? "swagger2" : "openapi3";
}
