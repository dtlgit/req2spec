import type { Field } from "@req2spec/schema";
import { object, pointer, string, validName, vendor, ParseContext, type Json, type RecordJson } from "./models.js";

type Direction = "request" | "response";
type Resolved = { schema: RecordJson; loc: string; refs: string[]; unresolved?: boolean };

export function resolve(ctx: ParseContext, input: unknown, loc: string, refs: string[] = [], schemaMode = false): Resolved {
  if (refs.length > 48) ctx.budget(49);
  const raw = object(input);
  const ref = string(raw.$ref);
  if (!ref) return { schema: raw, loc, refs };
  if (!ref.startsWith("#/")) {
    ctx.issue("EXTERNAL_REFERENCE", "External references are not fetched; supply a bundled specification", loc, "error");
    return { schema: raw, loc, refs, unresolved: true };
  }
  if (refs.includes(ref)) {
    ctx.issue("CIRCULAR_REFERENCE", "Recursive reference retained as an unknown boundary", loc);
    return { schema: raw, loc, refs, unresolved: true };
  }
  let value: unknown = ctx.root;
  try {
    for (const part of decodeURIComponent(ref.slice(2)).split("/")) {
      const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
      const record = object(value);
      if (!Object.hasOwn(record, key)) throw new Error();
      value = record[key];
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
  } catch {
    ctx.issue("UNRESOLVED_REFERENCE", "Local reference target was not found", loc, "error");
    return { schema: raw, loc, refs, unresolved: true };
  }
  const resolved = resolve(ctx, value, ref, [...refs, ref], schemaMode);
  const siblings = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "$ref"));
  const schema: RecordJson = { ...resolved.schema, ...siblings, "x-source-ref": ref };
  const constraints = Object.fromEntries(Object.entries(siblings).filter(([key]) =>
    !["description", "summary", "example", "nullable"].includes(key) && !key.startsWith("x-")));
  if (schemaMode && !resolved.unresolved && Object.keys(constraints).some(key =>
    ["type", "properties", "items", "allOf", "oneOf", "anyOf", "required", "enum", "const"].includes(key))) {
    // Resolve schema intersections at every alias, not just the outermost reference.
    return { ...resolved, schema: {
      ...(resolved.schema.type !== undefined ? { type: resolved.schema.type } : {}),
      description: schema.description ?? "", nullable: schema.nullable ?? false, ...vendor(schema),
      allOf: [
        { ...resolved.schema, "x-origin-location": resolved.loc },
        { ...(resolved.schema.type !== undefined ? { type: resolved.schema.type } : {}), ...constraints, "x-origin-location": loc },
      ],
    } };
  }
  return { ...resolved, schema: schemaMode && Object.keys(constraints).length
    ? { ...schema, "x-ref-sibling-constraints": constraints } : schema };
}

export function mapField(ctx: ParseContext, name: string, input: unknown, required: boolean, loc: string,
  direction: Direction, refs: string[] = [], depth = 0): Field {
  ctx.budget(depth);
  const resolved = resolve(ctx, input, loc, refs, true);
  const schema = resolved.schema;
  loc = resolved.loc;
  loc = string(schema["x-origin-location"]) || loc;
  const extensions: RecordJson = { ...vendor(schema) };
  const nonMapped = Object.fromEntries(Object.entries(schema).filter(([key]) =>
    !["type", "properties", "items", "required", "enum", "description", "example", "nullable", "allOf", "oneOf", "anyOf"].includes(key) && !key.startsWith("x-")));
  if (Object.keys(nonMapped).length) extensions["x-schema"] = nonMapped;
  const types = Array.isArray(schema.type) ? schema.type.map(string) : [string(schema.type)];
  let nullable = schema.nullable === true || schema["x-nullable"] === true || types.includes("null");
  const base = {
    name, required, nullable, enum: [] as (string | number | boolean | null)[],
    desc: string(schema.description), role: direction === "request" ? "submit" as const : "display" as const,
    usedAt: [], source: "api-doc" as const, evidence: ctx.evidence(loc),
    confidence: resolved.unresolved ? 0.3 : 1, parseConfidence: resolved.unresolved ? "low" as const : "high" as const,
    ...(schema.example !== undefined ? { example: schema.example } : {}),
    extensions,
  };
  if (resolved.unresolved) return { ...base, type: "unknown" };
  if (typeof input === "boolean") {
    ctx.issue("BOOLEAN_SCHEMA", "Boolean JSON Schema retained as an unknown constraint", loc);
    return { ...base, type: "unknown", extensions: { ...extensions, "x-boolean-schema": input } };
  }
  if (Array.isArray(schema.allOf)) {
    const variants = schema.allOf.map((part, index) => mapField(ctx, "$variant", part, false,
      pointer(pointer(loc, "allOf"), String(index)), direction, resolved.refs, depth + 1));
    const own = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "allOf"));
    if (own.type !== undefined || own.properties !== undefined) {
      variants.push(mapField(ctx, "$variant", own, false, loc, direction, resolved.refs, depth + 1));
    }
    // Retain source branches, not duplicate expanded trees (nested allOf can otherwise grow exponentially on serialization).
    extensions["x-allOf"] = schema.allOf;
    if (variants.length && variants.every(variant => variant.type === "object")) {
      const children = new Map<string, Field>();
      for (const variant of variants) {
        if (variant.type !== "object") continue;
        for (const child of variant.children) {
          const previous = children.get(child.name);
          if (!previous) { children.set(child.name, child); continue; }
          children.set(child.name, intersection(ctx, previous, child, loc, depth + 1));
        }
      }
      // Required-only allOf branches can constrain properties in other branches.
      const requiredNames = new Set<string>();
      if (Array.isArray(schema.required)) schema.required.forEach(item => requiredNames.add(string(item)));
      schema.allOf.forEach((part, index) => {
        const value = resolve(ctx, part, pointer(pointer(loc, "allOf"), String(index)), resolved.refs).schema;
        if (Array.isArray(value.required)) value.required.forEach(item => requiredNames.add(string(item)));
      });
      return { ...base, nullable: base.nullable || variants.every(variant => variant.nullable), type: "object", children: [...children.values()].map(child =>
        requiredNames.has(child.name) ? { ...child, required: true } : child) };
    }
    if (variants.length && variants.every(variant => variant.type === variants[0]!.type)) {
      const first = variants[0]!;
      if (!["object", "array", "union", "unknown"].includes(first.type)) {
        const enums = variants.filter(variant => variant.enum.length).map(variant => variant.enum);
        const values = enums.length ? enums[0]!.filter(value => enums.every(list => list.includes(value))) : [];
        if (enums.length && !values.length) ctx.issue("ALLOF_CONFLICT", "allOf enum intersection is empty", loc, "error");
        return { ...base, type: first.type as "string" | "int" | "number" | "boolean", nullable: variants.every(variant => variant.nullable),
          enum: values, desc: base.desc || first.desc };
      }
    }
    ctx.issue("ALLOF_INTERSECTION", "Non-object intersection cannot be represented exactly; branches retained", loc);
    return { ...base, type: "unknown", confidence: 0.4, parseConfidence: "low" };
  }
  const unionKey = Array.isArray(schema.oneOf) ? "oneOf" : Array.isArray(schema.anyOf) ? "anyOf" : undefined;
  const nonNullTypes = types.filter(type => type && type !== "null");
  if (unionKey || nonNullTypes.length > 1) {
    const inputs = unionKey ? schema[unionKey] as Json[] : nonNullTypes.map(type => {
      const variant: RecordJson = { ...schema, type };
      if (Array.isArray(schema.enum)) variant.enum = schema.enum.filter(value =>
        type === "integer" ? typeof value === "number" && Number.isInteger(value) : typeof value === type);
      return variant;
    });
    const variants = inputs.map((part, index) => mapField(ctx, "$variant", part, false,
      pointer(pointer(loc, unionKey ?? "type"), String(index)), direction, resolved.refs, depth + 1));
    nullable ||= variants.some(variant => variant.nullable);
    extensions["x-composition"] = unionKey ?? "type";
    if (unionKey && (schema.properties !== undefined || schema.type !== undefined)) {
      extensions["x-composition-siblings"] = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== unionKey));
      ctx.issue("COMPOSITION_SIBLINGS", "Composition sibling constraints retained; review their intersection with alternatives", loc);
    }
    const values = Array.isArray(schema.enum) ? schema.enum.filter(value =>
      value === null || ["string", "number", "boolean"].includes(typeof value)) as (string | number | boolean | null)[] : [];
    if (Array.isArray(schema.enum) && (values.length !== schema.enum.length || (values.includes(null) && !nullable))) {
      extensions["x-unmapped-enum"] = schema.enum;
      ctx.issue("INVALID_ENUM", "Composition enum contains values not representable by scalar enum/nullability", loc, "error");
    }
    if (variants.length >= 2) return { ...base, nullable, enum: [...new Set(values.filter(value => value !== null || nullable))], type: "union", variants };
    if (variants.length === 1) return { ...variants[0]!, ...base, nullable, type: variants[0]!.type } as Field;
    ctx.issue("EMPTY_COMPOSITION", "Composition has no alternatives", loc, "error");
    return { ...base, type: "unknown", confidence: 0.3, parseConfidence: "low" };
  }
  const rawType = nonNullTypes[0] ?? "";
  const type: Field["type"] = rawType === "integer" ? "int"
    : ["string", "number", "boolean", "array", "object"].includes(rawType) ? rawType as Field["type"]
      : schema.properties !== undefined || schema.additionalProperties !== undefined || Array.isArray(schema.required) ? "object"
        : schema.items !== undefined ? "array" : "unknown";
  let field: Field;
  if (type === "object") {
    const requiredNames = Array.isArray(schema.required) ? schema.required.map(string) : [];
    const children: Field[] = [];
    const excluded: RecordJson = {};
    const unmapped: RecordJson = {};
    for (const [key, value] of Object.entries(object(schema.properties))) {
      if (!validName(key)) {
        unmapped[key] = value;
        ctx.issue("UNREPRESENTABLE_NAME", `Property name cannot be represented by contract v0.1: ${key}`, pointer(pointer(loc, "properties"), key), "error");
        continue;
      }
      const childSchema = resolve(ctx, value, pointer(pointer(loc, "properties"), key), resolved.refs).schema;
      if ((direction === "request" && childSchema.readOnly === true) || (direction === "response" && childSchema.writeOnly === true)) {
        excluded[key] = value;
        continue;
      }
      children.push(mapField(ctx, key, value, requiredNames.includes(key),
        pointer(pointer(loc, "properties"), key), direction, resolved.refs, depth + 1));
    }
    if (Object.keys(unmapped).length) extensions["x-unmapped-properties"] = unmapped;
    if (Object.keys(excluded).length) extensions["x-direction-excluded-properties"] = excluded;
    for (const key of requiredNames) {
      if (schema.properties !== undefined && !Object.hasOwn(object(schema.properties), key)) ctx.issue("REQUIRED_WITHOUT_PROPERTY", `Required key has no property schema: ${key}`, loc);
    }
    field = { ...base, type: "object", children };
  } else if (type === "array") {
    if (schema.items === undefined) ctx.issue("MISSING_ITEMS", "Array item schema is absent", loc);
    if (Array.isArray(schema.items)) ctx.issue("TUPLE_SCHEMA", "Tuple items retained in x-schema; contract has one unknown item", loc);
    field = { ...base, type: "array", items: mapField(ctx, "$item", Array.isArray(schema.items) ? {} : schema.items,
      false, pointer(loc, "items"), direction, resolved.refs, depth + 1) };
    if (Array.isArray(schema.items)) extensions["x-tuple-items"] = schema.items;
  } else {
    field = { ...base, type: type as "string" | "int" | "number" | "boolean" | "unknown" };
    if (type === "unknown" && rawType !== "null") {
      ctx.issue("UNKNOWN_TYPE", "Schema type is missing or unsupported; no type inferred from examples", loc);
      field.confidence = 0.5; field.parseConfidence = "low";
    }
    if (types.includes("null") && !nonNullTypes.length) extensions["x-null-only"] = true;
  }
  const values: Json[] = Array.isArray(schema.enum) ? schema.enum : schema.const !== undefined ? [schema.const] : [];
  if (values.length) {
    if (values.every(value => value === null ? field.nullable
      : !["string", "number", "boolean"].includes(typeof value) ? false
      : field.type === "unknown" || (field.type === "int" ? typeof value === "number" && Number.isInteger(value)
        : typeof value === field.type))) {
      field.enum = [...new Set(values.map(value => JSON.stringify(value)))].map(value => JSON.parse(value));
    } else {
      extensions["x-unmapped-enum"] = values;
      ctx.issue("INVALID_ENUM", "Enum values do not match the declared type/nullability", loc, "error");
      field.confidence = 0.4; field.parseConfidence = "low";
    }
  }
  return field;
}

function intersection(ctx: ParseContext, a: Field, b: Field, loc: string, depth: number): Field {
  ctx.budget(depth);
  const common = {
    ...a, required: a.required || b.required, nullable: a.nullable && b.nullable, desc: a.desc || b.desc,
    extensions: { ...a.extensions, "x-allOf-property": [
      { evidence: a.evidence, constraints: a.extensions ?? {} },
      { evidence: b.evidence, constraints: b.extensions ?? {} },
    ] as unknown as Json },
  };
  if (a.type === "object" && b.type === "object") {
    const children = new Map(a.children.map(child => [child.name, child]));
    for (const child of b.children) {
      const previous = children.get(child.name);
      children.set(child.name, previous ? intersection(ctx, previous, child, loc, depth + 1) : child);
    }
    return { ...common, type: "object", children: [...children.values()] };
  }
  if (a.type === "array" && b.type === "array") return { ...common, type: "array", items: intersection(ctx, a.items, b.items, loc, depth + 1) };
  const scalar = ["string", "int", "number", "boolean"];
  if ((a.type === b.type && scalar.includes(a.type)) || ([a.type, b.type].every(type => ["int", "number"].includes(type)))) {
    const values = a.enum.length && b.enum.length ? a.enum.filter(value => b.enum.includes(value)) : a.enum.length ? a.enum : b.enum;
    if ((a.enum.length && b.enum.length && !values.length)) {
      ctx.issue("ALLOF_CONFLICT", `Enum intersection is empty for ${a.name}`, loc, "error");
    }
    const type = a.type === "int" || b.type === "int" ? "int" : a.type as "string" | "number" | "boolean";
    const narrowed = values.filter(value => value === null ? common.nullable : type !== "int" || (typeof value === "number" && Number.isInteger(value)));
    return { ...common, type, enum: narrowed };
  }
  if (JSON.stringify(shape(a)) === JSON.stringify(shape(b))) return common as Field;
  ctx.issue("ALLOF_CONFLICT", `Incompatible intersection for property ${a.name}; both declarations retained`, loc);
  const clean = Object.fromEntries(Object.entries(common).filter(([key]) => !["type", "children", "items", "variants"].includes(key))) as Omit<Field, "type">;
  return { ...clean, type: "unknown", enum: [], confidence: 0.4, parseConfidence: "low",
    extensions: { "x-allOf-property": [a, b] as unknown as Json } } as Field;
}

function shape(field: Field): unknown {
  const { name, type, nullable, enum: values } = field;
  return { name, type, nullable, enum: values,
    ...(field.type === "object" ? { children: field.children.map(child => ({ required: child.required, shape: shape(child) })) } : {}),
    ...(field.type === "array" ? { items: shape(field.items) } : {}),
    ...(field.type === "union" ? { variants: field.variants.map(shape) } : {}) };
}

export function rootFields(root: Field, direction: Direction): Field[] {
  if (root.type === "object") return root.children.map(child =>
    direction === "request" ? { ...child, location: "body" } : child);
  return [{ ...root, name: direction === "request" ? "_body" : "_response",
    ...(direction === "request" ? { location: "body" as const } : {}),
    extensions: { ...root.extensions, "x-root-value": true } }];
}
