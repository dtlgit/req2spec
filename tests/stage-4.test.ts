import { mkdtemp, readFile, readdir, mkdir, writeFile, symlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { contractSchema } from "../packages/contract-schema/src/index.js";
import { sha256 } from "../packages/analysis-core/src/index.js";
import { diffContracts, renderDiffMd, confirmMapping, readMappings, diffResultSchema,
  exportDiffJsonSchema, exportMappingJsonSchema } from "../packages/diff-engine/src/index.js";
import { checkBudget, stable, type Mapping } from "../packages/diff-engine/src/models.js";
import { flatten } from "../packages/diff-engine/src/fields.js";
import { normalizeName } from "../packages/diff-engine/src/match.js";
import { contract, field, scenarios } from "../fixtures/stage-4/cases.mjs";

const temporary = () => mkdtemp(path.join(os.tmpdir(), "interface-diff-stage4-"));
const route = { method: "POST" as const, path: "/rewards" };
const f = (name: string, overrides = {}) => field("frontend", name, overrides);
const b = (name: string, overrides = {}) => field("backend", name, overrides);
const pair = (front = [f("points")], back = [b("points")]) =>
  ({ frontend: contract("frontend", [], front), backend: contract("backend", [], back) });
const mapping = (frontendPath = "userId", backendPath = "user_id"): Mapping =>
  ({ kind: "field", frontend: route, backend: route, direction: "response", frontendPath, backendPath });
const confirmation = (input: ReturnType<typeof pair>, mappingDirectory: string, confirmations: Mapping[], extras = {}) =>
  ({ ...input, mappingDirectory, confirmations, confirmed: true, confirmedBy: "stage-4-reviewer", reason: "Verified business identity and call-site implementation", ...extras });
const run = async (input: ReturnType<typeof pair>, extras = {}) =>
  diffContracts({ frontend: input.frontend, backend: input.backend, mappingDirectory: await temporary(), ...extras });
const p0Keys = (diff: Awaited<ReturnType<typeof diffContracts>>) => diff.differences
  .filter(item => item.severity === "P0" && !item.needsHumanConfirm)
  .map(item => `${item.type}:${item.direction}:${item.frontend?.path}:${item.facts.property}`).sort();

describe("stage 4 classification and deterministic output", () => {
  it.each(Object.entries(scenarios()))("matches the explicitly labelled synthetic P0 set for %s", async (_name, input) => {
    contractSchema.parse(input.frontend);
    contractSchema.parse(input.backend);
    const diff = await run(input, input.embeddings ? { embeddings: input.embeddings } : {});
    expect(p0Keys(diff)).toEqual([...input.expectedConfirmedP0].sort());
    diffResultSchema.parse(diff);
  });
  it("covers all eight categories with field-precise impacts and two remediation choices", async () => {
    const diff = await run(scenarios().mixed);
    expect(Object.values(diff.summary.byType).every(count => count > 0)).toBe(true);
    for (const item of diff.differences.filter(item => item.frontend)) {
      expect(item.impacts.every(impact => impact.precision === "field" && impact.usage?.loc.startsWith("L"))).toBe(true);
      expect(item.suggestions.backend).toBeTruthy();
      expect(item.suggestions.frontend).toBeTruthy();
    }
    expect(diff.summary.conclusion).toBe("blocked");
    expect(diff.summary.confirmedP0).toBe(6);
  });
  it("produces identical diff JSON and document 2 bytes on repeat without creating a store", async () => {
    const directory = await temporary();
    const input = { ...scenarios().mixed, expectedConfirmedP0: undefined, mappingDirectory: path.join(directory, "absent") };
    delete input.expectedConfirmedP0;
    const one = await diffContracts(input);
    const two = await diffContracts(input);
    expect(JSON.stringify(one)).toBe(JSON.stringify(two));
    expect(renderDiffMd({ diff: one })).toBe(renderDiffMd({ diff: two }));
    expect(await readdir(directory)).toEqual([]);
  });
  it("keeps records stable across field and enum order changes", async () => {
    const input = scenarios().mixed;
    const first = await run(input);
    input.frontend.endpoints[0].response.fields.reverse();
    input.backend.endpoints[0].response.fields.reverse();
    input.frontend.endpoints[0].response.fields.find(item => item.name === "status")!.enum.reverse();
    const second = await run(input);
    expect(second.differences).toEqual(first.differences);
    expect(second.matches).toEqual(first.matches);
    // The baseline hash intentionally records the original contract's array ordering.
    expect(second.baseline.frontend).not.toBe(first.baseline.frontend);
  });
  it.each(["submit", "display", "filter", "pagination", "state", "auth"])("assigns missing-field severity by %s role", async role => {
    const diff = await run(pair([f("points", { role })], []));
    expect(diff.differences[0]?.severity).toBe(["filter", "pagination"].includes(role) ? "P1" : "P0");
  });
  it.each(["request", "response"] as const)("classifies required mismatch on %s", async direction => {
    const input = pair();
    input.frontend.endpoints[0][direction].fields = [f("points", { required: false })];
    input.backend.endpoints[0][direction].fields = [b("points")];
    const diff = await run(input);
    expect(diff.differences.find(item => item.type === "REQUIRED_MISMATCH")?.severity).toBe(direction === "request" ? "P0" : "P1");
  });
  it("does not silently lose unmatched empty containers", async () => {
    const diff = await run(pair([f("empty", { type: "object", children: [] })], []));
    expect(diff.differences.some(item => item.type === "MISSING_IN_BACKEND" && item.frontend?.path === "empty")).toBe(true);
  });
  it("checks endpoint absence without incorrectly downgrading a documented blocker", async () => {
    const input = pair();
    input.backend.endpoints = [];
    const diff = await run(input);
    expect(diff.differences.filter(item => item.type === "MISSING_IN_BACKEND").every(item => !item.needsHumanConfirm)).toBe(true);
    expect(diff.summary.conclusion).toBe("blocked");
  });
  it("checks envelopes, formats, error codes, states, pagination and null semantics", async () => {
    const keys = ["x-error-codes", "x-state-enums", "x-pagination", "x-null-semantics", "x-envelope"];
    const input = pair([f("points", { extensions: { ...f("points").extensions, "x-schema": { format: "date-time" } } })]);
    input.frontend.endpoints[0].response.envelope = true;
    input.frontend.endpoints[0].extensions = Object.fromEntries(keys.map(key => [key, ["documented"]]));
    input.frontend.conventions.auth = "Authorization";
    const diff = await run(input);
    expect(diff.differences.map(item => item.facts.property)).toEqual(expect.arrayContaining([...keys, "format", "response.envelope", "conventions.auth"]));
    expect(diff.differences.every(item => item.needsHumanConfirm)).toBe(true);
  });
  it("does not treat proposed conventions as backend bugs", async () => {
    const input = pair();
    input.frontend.conventions.auth = "Authorization";
    input.frontend.extensions = { "x-global-conventions-proposed": true };
    const diff = await run(input);
    expect(diff.differences).toEqual([]);
    expect(diff.notices.some(value => value.startsWith("FRONTEND_CONVENTIONS_ARE_PROPOSALS"))).toBe(true);
  });
  it("validates exported JSON schemas against outputs and the mapping store", async () => {
    const ajv = new Ajv2020({ strict: false });
    addFormats(ajv);
    const validate = ajv.compile(exportDiffJsonSchema());
    expect(validate(await run(scenarios().mixed)), JSON.stringify(validate.errors)).toBe(true);
    const validateMapping = ajv.compile(exportMappingJsonSchema());
    expect(validateMapping((await readMappings("synthetic-stage-4", await temporary())).data)).toBe(true);
  });
});

describe("stage 4 matching, recursive fields and uncertainty", () => {
  it.each([["userId", "user_id"], ["UserId", "user_id"], ["uid", "user_id"], ["user-id", "user_id"]])("normalizes %s to %s but requires confirmation", async (front, back) => {
    const diff = await run(pair([f(front)], [b(back)]));
    expect(diff.matches[0]?.tier).toBe("normalized");
    expect(diff.differences.find(item => item.type === "NAMING_MISMATCH")?.needsHumanConfirm).toBe(true);
    expect(diff.summary.byType.MISSING_IN_BACKEND).toBe(0);
  });
  it("handles acronym normalization", () => expect(normalizeName("HTTPUserId")).toBe("http_user_id"));
  it("does not choose among ambiguous normalized aliases", async () => {
    const diff = await run(pair([f("uid"), f("userId")], [b("user_id")]));
    expect(diff.matches).toEqual([]);
    expect(diff.summary.byType.MISSING_IN_BACKEND).toBe(2);
    expect(diff.notices.some(value => value.startsWith("AMBIGUOUS_FIELD_MATCH"))).toBe(true);
  });
  it("keeps query/body/header namespaces isolated", async () => {
    const input = { frontend: contract("frontend", [f("userId", { location: "query" }), f("userId", { location: "body" })]),
      backend: contract("backend", [b("user_id", { location: "body" }), b("user_id", { location: "header" })]) };
    const diff = await run(input);
    expect(diff.matches.map(value => value.frontendPath)).toEqual(["body:userId"]);
    expect(diff.differences.some(value => value.frontend?.path === "query:userId" && value.type === "MISSING_IN_BACKEND")).toBe(true);
  });
  it("normalizes route parameter names without folding static URL case or HTTP methods", async () => {
    const input = pair();
    input.frontend.endpoints[0].path = "/users/{id}";
    input.backend.endpoints[0].path = "/users/{user_id}";
    const normalized = await run(input);
    expect(normalized.matches).toHaveLength(1);
    expect(normalized.differences.some(item => item.facts.property === "endpointPath" && item.needsHumanConfirm)).toBe(true);
    input.backend.endpoints[0].path = "/Users/{id}";
    expect((await run(input)).matches).toEqual([]);
    input.backend.endpoints[0].path = "/users/{id}";
    input.backend.endpoints[0].method = "GET";
    expect((await run(input)).matches).toEqual([]);
  });
  it("detects array item scalar types and nested child changes", async () => {
    const diff = await run(pair([f("items", { type: "array", items: f("$item", { type: "int" }) })],
      [b("items", { type: "array", items: b("$item") })]));
    expect(diff.differences.find(item => item.type === "TYPE_MISMATCH")?.frontend?.path).toBe("items[]");
  });
  it("sorts union variants consistently and retains low-certainty branch mismatches", async () => {
    const input = pair([f("value", { type: "union", variants: [f("$variant"), f("$variant", { type: "int" })] })],
      [b("value", { type: "union", variants: [b("$variant", { type: "int" }), b("$variant")] })]);
    expect((await run(input)).differences).toEqual([]);
    input.backend.endpoints[0].response.fields[0].variants[0].type = "boolean";
    const changed = await run(input);
    expect(changed.differences.some(item => item.type === "TYPE_MISMATCH" && item.needsHumanConfirm)).toBe(true);
    expect(changed.summary.confirmedP0).toBe(0);
  });
  it.each([
    { confidence: 0.69 }, { parseConfidence: "low" }, { type: "unknown" },
    { extensions: { "x-implicit-container": true } },
  ])("retains candidate P0 without a definite blocker for uncertain fields %j", async overrides => {
    const diff = await run(pair([f("points", overrides)], []));
    expect(diff.summary).toMatchObject({ confirmedP0: 0, reviewP0: 1, conclusion: "review-required" });
  });
  it("inherits parent uncertainty and precise usage but never invents code lines", async () => {
    const input = pair([f("container", { type: "object", confidence: 0.6,
      children: [f("points", { extensions: {} })] })], []);
    const diff = await run(input);
    const missing = diff.differences.find(item => item.frontend?.path === "container.points")!;
    expect(missing.needsHumanConfirm).toBe(true);
    expect(missing.impacts[0]?.precision).toBe("field");
    input.frontend.endpoints[0].response.fields[0].extensions = {};
    const imprecise = await run(input);
    expect(imprecise.differences[0]?.impacts[0]?.precision).toBe("endpoint");
    expect(renderDiffMd({ diff: imprecise })).toContain("字段访问行仍需补齐");
  });
  it("marks undocumented required/nullability differences as review", async () => {
    const input = pair([f("points", { required: false, nullable: true })],
      [b("points", { extensions: { "x-required-known": false, "x-nullable-known": false } })]);
    const diff = await run(input);
    expect(diff.summary.confirmedP0).toBe(0);
    expect(diff.differences.flatMap(item => item.reviewReasons)).toEqual(expect.arrayContaining(["REQUIREDNESS_NOT_DOCUMENTED", "NULLABILITY_NOT_DOCUMENTED"]));
  });
  it("includes endpoint open questions even when fields align and reviews actual alternative responses only", async () => {
    const input = pair();
    input.backend.endpoints[0].extensions = { "x-responses": [{}] };
    expect((await run(input)).summary.conclusion).toBe("no-confirmed-blockers");
    input.backend.endpoints[0].openQuestions = ["Which response status is used?"];
    expect((await run(input)).summary.conclusion).toBe("review-required");
    input.backend.endpoints[0].openQuestions = [];
    input.backend.endpoints[0].extensions["x-responses"].push({});
    expect((await run(input)).notices.some(value => value.startsWith("PRIMARY_VIEW_ONLY"))).toBe(true);
  });
  it.each(["request", "response"] as const)("does not declare a primary-view %s mismatch definite when branch selection is unknown", async direction => {
    const input = { frontend: contract("frontend"), backend: contract("backend") };
    input.frontend.endpoints[0][direction].fields = [f("points", { type: "int" })];
    input.backend.endpoints[0][direction].fields = [b("points")];
    input.backend.endpoints[0].extensions = { [direction === "request" ? "x-request-bodies" : "x-responses"]: [{}, {}] };
    const diff = await run(input);
    expect(diff.summary).toMatchObject({ confirmedP0: 0, reviewP0: 1 });
    expect(diff.differences[0]?.reviewReasons).toContain("ALTERNATIVE_BRANCH_SELECTION_REQUIRES_REVIEW");
  });
});

describe("stage 4 supplied embeddings are suggestions, never proof", () => {
  it("retains missing/extra facts and a scored human-review suggestion", async () => {
    const { frontend, backend, embeddings } = scenarios().semantic;
    const diff = await run({ frontend, backend }, { embeddings });
    expect(diff.semanticCandidates).toMatchObject([{ score: 1, needsHumanConfirm: true }]);
    expect(diff.summary.byType).toMatchObject({ MISSING_IN_BACKEND: 1, EXTRA_IN_BACKEND: 1, NAMING_MISMATCH: 1 });
    expect(diff.baseline.embeddingModel).toBe("synthetic-vector-fixture");
    expect(diff.matches).toEqual([]);
  });
  it.each(["zero", "dimension", "duplicate", "missing-selector"])("rejects %s embedding input", async invalid => {
    const { frontend, backend, embeddings } = scenarios().semantic;
    if (invalid === "zero") embeddings.frontend[0].vector = [0, 0];
    if (invalid === "dimension") embeddings.backend[0].vector = [1];
    if (invalid === "duplicate") embeddings.frontend.push(embeddings.frontend[0]);
    if (invalid === "missing-selector") embeddings.frontend[0].fieldPath = "nonexistent";
    await expect(run({ frontend, backend }, { embeddings })).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
  });
  it("requires threshold, separation margin and a mutual best match", async () => {
    const { frontend, backend, embeddings } = scenarios().semantic;
    backend.endpoints[0].response.fields.push(b("other_label"));
    embeddings.backend.push({ ...embeddings.backend[0], fieldPath: "other_label" });
    expect((await run({ frontend, backend }, { embeddings })).semanticCandidates).toEqual([]);
    embeddings.backend[1].vector = [0, 1];
    embeddings.frontend[0].vector = [0.5, 0.5];
    expect((await run({ frontend, backend }, { embeddings })).semanticCandidates).toEqual([]);
  });
  it("scales large finite vector coordinates without overflow", async () => {
    const { frontend, backend, embeddings } = scenarios().semantic;
    embeddings.frontend[0].vector = [1e308, 1e308];
    embeddings.backend[0].vector = [1e308, 1e308];
    expect((await run({ frontend, backend }, { embeddings })).semanticCandidates[0]?.score).toBe(1);
  });
  it("bounds expensive pairwise comparisons independently of input size", async () => {
    const input = pair(Array.from({ length: 150 }, (_, i) => f(`front_${i}`)), Array.from({ length: 150 }, (_, i) => b(`back_${i}`)));
    const embeddings = { model: "operation-budget", threshold: 0.9, margin: 0.05,
      frontend: input.frontend.endpoints[0].response.fields.map(value => ({ endpoint: route, direction: "response", fieldPath: value.name, vector: Array(600).fill(1) })),
      backend: input.backend.endpoints[0].response.fields.map(value => ({ endpoint: route, direction: "response", fieldPath: value.name, vector: Array(600).fill(1) })) };
    await expect(run(input, { embeddings })).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE", message: "Embedding comparison exceeds the operation budget" });
  });
});

describe("stage 4 explicit confirmation persistence", () => {
  it("persists only after explicit assertion and reruns without naming review; repeat is idempotent", async () => {
    const input = pair([f("userId")], [b("user_id")]);
    const directory = await temporary();
    const initial = await diffContracts({ ...input, mappingDirectory: directory });
    const args = confirmation(input, directory, [mapping()], { expectedRevision: initial.baseline.mappingRevision });
    await expect(confirmMapping({ ...args, confirmed: false })).rejects.toThrow();
    expect(await readdir(directory)).toEqual([]);
    const written = await confirmMapping(args);
    expect(written).toMatchObject({ changed: true, entryCount: 1 });
    const again = await confirmMapping({ ...args, expectedRevision: written.revision });
    expect(again).toEqual({ ...written, changed: false });
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.differences).toEqual([]);
    expect(diff.matches[0]?.tier).toBe("confirmed");
    const names = await readdir(directory);
    expect(names).toHaveLength(1);
    expect(names[0]).toBe(`${sha256(input.frontend.meta.project).slice(7)}.json`);
    expect((await readMappings(input.frontend.meta.project, directory)).data.entries[0]).toMatchObject({ confirmedBy: "stage-4-reviewer" });
  });
  it("scopes confirmed aliases by project, endpoint and direction", async () => {
    const input = pair([f("userId")], [b("user_id")]);
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [mapping()]));
    input.frontend.endpoints[0].request.fields = [f("userId", { location: "body" })];
    input.backend.endpoints[0].request.fields = [b("user_id", { location: "body" })];
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.differences.filter(item => item.type === "NAMING_MISMATCH").map(item => item.direction)).toEqual(["request"]);
    input.frontend.meta.project = "different-project";
    input.backend.meta.project = "different-project";
    expect((await diffContracts({ ...input, mappingDirectory: directory })).matches.every(item => item.tier !== "confirmed")).toBe(true);
  });
  it("makes endpoint mapping explicit and preserves confirmed P0 under that mapping", async () => {
    const input = pair([f("points", { type: "int" })], [b("points")]);
    input.backend.endpoints[0].path = "/legacy-rewards";
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [{ kind: "endpoint", frontend: route, backend: { ...route, path: "/legacy-rewards" } }]));
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.summary.confirmedP0).toBe(1);
  });
  it("applies confirmed parent renames to descendants without stealing explicit child mappings", async () => {
    const input = pair([f("payload", { type: "object", children: [f("points")] })],
      [b("data", { type: "object", children: [b("points")] })]);
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [mapping("payload", "data")]));
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.differences).toEqual([]);
    expect(diff.matches.find(item => item.frontendPath === "payload.points")?.backendPath).toBe("data.points");
  });
  it("does not replace stale human choices with an exact-name guess", async () => {
    const input = pair([f("userId")], [b("user_id")]);
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [mapping()]));
    input.backend.endpoints[0].response.fields = [b("userId")];
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.matches).toEqual([]);
    expect(diff.summary.byType.MISSING_IN_BACKEND).toBe(1);
    expect(diff.notices.some(value => value.startsWith("STALE_FIELD_MAPPING"))).toBe(true);
    expect(diff.summary.confirmedP0).toBe(0);
    expect(diff.summary.reviewP0).toBe(1);
  });
  it("does not replace descendants of stale parent mappings with guessed alignment", async () => {
    const input = pair([f("payload", { type: "object", children: [f("points")] })],
      [b("data", { type: "object", children: [b("points")] })]);
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [mapping("payload", "data")]));
    input.backend.endpoints[0].response.fields[0].name = "payload";
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.matches).toEqual([]);
    expect(diff.differences[0]?.reviewReasons).toContain("STALE_MAPPING_REQUIRES_REVIEW");
  });
  it("does not let a confirmed field rename conceal array/object hierarchy mismatch", async () => {
    const input = pair([f("items", { type: "array", items: f("$item", { type: "object", children: [f("points")] }) })],
      [b("data", { type: "object", children: [b("points")] })]);
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [mapping("items[].points", "data.points")]));
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.summary.byType.NESTING_MISMATCH).toBe(1);
    expect(diff.summary.confirmedP0).toBe(1);
  });
  it.each(["request", "response"] as const)("registers implemented directional %s scalar conversion, not a mere type alias", async direction => {
    const input = { frontend: contract("frontend"), backend: contract("backend") };
    input.frontend.endpoints[0][direction].fields = [f("points", { type: "int" })];
    input.backend.endpoints[0][direction].fields = [b("points")];
    const prefix = direction === "request" ? "body:" : "";
    const conversion = { from: direction === "request" ? "int" : "string", to: direction === "request" ? "string" : "int",
      rationale: "Verified range checking and conversion at the documented call site", usage: { screen: "rewards", component: "demo/rewards.vue", loc: "L7", role: "display" } };
    const entry = { ...mapping(prefix + "points", prefix + "points"), direction, conversion };
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [entry]));
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.summary.byType.TYPE_MISMATCH).toBe(0);
    expect(renderDiffMd({ diff })).toContain(conversion.rationale);
    input.backend.endpoints[0][direction].fields[0].type = "boolean";
    const stale = await diffContracts({ ...input, mappingDirectory: directory });
    expect(stale.summary.byType.TYPE_MISMATCH).toBe(1);
    expect(stale.matches[0]?.conversion).toBeUndefined();
    expect(renderDiffMd({ diff: stale })).not.toContain(conversion.rationale);
  });
  it("does not suppress type mismatches for confirmed names without conversions", async () => {
    const input = pair([f("userId", { type: "int" })], [b("user_id")]);
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [mapping()]));
    expect((await diffContracts({ ...input, mappingDirectory: directory })).summary.confirmedP0).toBe(1);
  });
  it("rejects unsupported conversion claims and invalid selectors", async () => {
    const input = pair([f("userId", { type: "int" })], [b("user_id")]);
    const directory = await temporary();
    const conversion = { from: "string", to: "number", rationale: "wrong type", usage: input.frontend.endpoints[0].usage[0] };
    await expect(confirmMapping(confirmation(input, directory, [{ ...mapping(), conversion }]))).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    await expect(confirmMapping(confirmation(input, directory, [mapping("absent", "user_id")]))).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    await expect(confirmMapping(confirmation(input, directory, [{ ...mapping(), backend: { ...route, method: "GET" } }]))).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
  });
  it("activates only an actually approved backend naming convention, never semantic aliases", async () => {
    const input = pair([f("userId"), f("uid")], [b("user_id"), b("uid")]);
    const directory = await temporary();
    await expect(confirmMapping(confirmation(input, directory, [mapping("uid", "uid")], { namingStyle: "camelCase" }))).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    await confirmMapping(confirmation(input, directory, [mapping("uid", "uid")], { namingStyle: "snake_case" }));
    const diff = await diffContracts({ ...input, mappingDirectory: directory });
    expect(diff.summary.byType.NAMING_MISMATCH).toBe(0);
    input.backend.endpoints[0].response.fields.push(b("unrelatedCamel"));
    expect((await diffContracts({ ...input, mappingDirectory: directory })).summary.byType.NAMING_MISMATCH).toBe(1);
  });
  it("rejects conflicting overwrite, revision races and many-to-one routes; keeps previous bytes", async () => {
    const input = pair([f("userId")], [b("user_id"), b("other")]);
    const directory = await temporary();
    await confirmMapping(confirmation(input, directory, [mapping()]));
    const name = (await readdir(directory))[0]!;
    const previous = await readFile(path.join(directory, name), "utf8");
    await expect(confirmMapping(confirmation(input, directory, [mapping("userId", "other")]))).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    await expect(confirmMapping(confirmation(input, directory, [mapping()], { expectedRevision: `sha256:${"0".repeat(64)}` }))).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    const second = structuredClone(input.frontend.endpoints[0]);
    second.id = "EP-002"; second.path = "/other";
    input.frontend.endpoints.push(second);
    await expect(confirmMapping(confirmation(input, directory, [{ ...mapping("userId", "other"), frontend: { ...route, path: "/other" } }]))).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    expect(await readFile(path.join(directory, name), "utf8")).toBe(previous);
    expect(await readdir(directory)).toEqual([name]);
  });
  it("serializes concurrent writers without dropping independent confirmations", async () => {
    const input = pair([f("userId"), f("points")], [b("user_id"), b("points")]);
    const directory = await temporary();
    await Promise.all([mapping(), mapping("points", "points")].map(entry => confirmMapping(confirmation(input, directory, [entry]))));
    expect((await readMappings(input.frontend.meta.project, directory)).data.entries).toHaveLength(2);
    expect(await readdir(directory)).toHaveLength(1);
  });
  it("rejects corrupt and cross-project stores without exposing stored contents", async () => {
    const directory = await temporary();
    const name = path.join(directory, `${sha256("synthetic-stage-4").slice(7)}.json`);
    for (const contents of ["private-corrupt-content", stable({ mappingVersion: "0.1", project: "wrong-project", entries: [] })]) {
      await writeFile(name, contents);
      await expect(diffContracts({ ...pair(), mappingDirectory: directory })).rejects.toMatchObject({ errorCode: "INVALID_INPUT", message: "Mapping store is invalid; repair it before continuing" });
    }
  });
  it("rejects junctions and symlink files without writing to their targets", async () => {
    const directory = await temporary();
    const target = path.join(directory, "target");
    await mkdir(target);
    const junction = path.join(directory, "junction");
    await symlink(target, junction, process.platform === "win32" ? "junction" : "dir");
    await expect(confirmMapping(confirmation(pair(), junction, [mapping("points", "points")]))).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    expect(await readdir(target)).toEqual([]);
  });
});

describe("stage 4 document 2 and safety budgets", () => {
  it.each(["产品管理", "产品管理功能"])("renders the document 2 feature title for %s without a duplicate suffix", async project => {
    const diff = await run(scenarios().mixed);
    diff.project = project;
    expect(renderDiffMd({ diff }).split("\n")[0]).toBe("# 产品管理功能前后端接口契约差异报告");
  });
  it("renders facts, evidence, precise links, both recommendations and separate review sections", async () => {
    const diff = await run(scenarios().mixed);
    const markdown = renderDiffMd({ diff, sourcePaths: { demoRoot: path.resolve("fixtures/stage-4") } });
    for (const item of diff.differences) expect(markdown).toContain(`### ${item.id}`);
    expect(markdown).toContain("差异事实");
    expect(markdown).toContain("## 参数差异总览");
    expect(markdown).toContain("## 契约差异总览");
    expect(markdown).toContain("前端要求 | 后端声明");
    expect(markdown).toContain("影响面");
    expect(markdown).toContain("建议改法（后端）");
    expect(markdown).toContain("建议改法（前端）");
    expect(markdown).toContain("对象访问或数组遍历与后端层级不一致");
    expect(markdown).toContain("请求组装和提交校验位置");
    expect(markdown).toContain("/demo/rewards.vue:2");
    expect(markdown).toContain("## 需人工复核");
    expect(markdown).not.toContain("某页面可能受影响");
  });
  it("refuses inconsistent summaries and duplicate IDs rather than rendering a false conclusion", async () => {
    const diff = await run(scenarios().mixed);
    const corrupted = structuredClone(diff);
    corrupted.summary.confirmedP0 = 0;
    expect(() => renderDiffMd({ diff: corrupted })).toThrow("summary");
    corrupted.summary = diff.summary;
    corrupted.differences[1].id = corrupted.differences[0].id;
    expect(() => renderDiffMd({ diff: corrupted })).toThrow("IDs");
    const falseConclusion = structuredClone(diff);
    falseConclusion.summary.conclusion = "no-confirmed-blockers";
    expect(() => renderDiffMd({ diff: falseConclusion })).toThrow("summary");
  });
  it("keeps backticks and markup in facts inside code spans", async () => {
    const diff = await run(scenarios().mixed);
    diff.differences[0].facts.frontend = "` **untrusted-text** [bad](https://invalid.example)";
    const markdown = renderDiffMd({ diff });
    expect(markdown).toContain("`` ");
    expect(markdown).not.toContain("<script");
  });
  it("rejects relative source roots", async () => {
    const diff = await run(pair());
    expect(() => renderDiffMd({ diff, sourcePaths: { demoRoot: "relative" } })).toThrow("absolute");
  });
  it("rejects project/side mismatches and invalid semantic contracts", async () => {
    const input = pair();
    await expect(run({ frontend: input.backend, backend: input.frontend })).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    input.backend.meta.project = "other";
    await expect(run(input)).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
    input.backend.meta.project = input.frontend.meta.project;
    input.frontend.endpoints[0].response.fields.push(f("points"));
    await expect(run(input)).rejects.toThrow("Duplicate field");
  });
  it("bounds structural input, cyclic input, expanded endpoint fields and payload bytes", async () => {
    let nested: unknown = null;
    for (let i = 0; i < 70; i++) nested = { child: nested };
    expect(() => checkBudget(nested)).toThrow("structural");
    const cyclic: { child?: unknown } = {}; cyclic.child = cyclic;
    expect(() => checkBudget(cyclic)).toThrow("finite JSON");
    expect(() => checkBudget("x".repeat(24 * 1024 * 1024))).toThrow("24 MiB");
    const input = pair(Array.from({ length: 2001 }, (_, i) => f(`field_${i}`)), []);
    expect(() => flatten(input.frontend.endpoints[0], "response")).toThrow("depth/node");
    await expect(run(input)).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
  });
  it("allows normal shared JSON references but bounds exponential expansion before stringifying", () => {
    const shared = { value: 1 };
    expect(() => checkBudget([shared, shared])).not.toThrow();
    let tree: unknown = { value: 1 };
    for (let i = 0; i < 20; i++) tree = [tree, tree];
    expect(() => checkBudget(tree)).toThrow("structural");
  });
});
