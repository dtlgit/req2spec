import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { contractSchema, exportContractJsonSchema, ROLES, SOURCES } from "../packages/contract-schema/src/index.js";

const folders = ["case-01-sign", "case-02-list", "case-03-reservation"];
const load = async (folder = folders[0]) => JSON.parse(await readFile(
  new URL(`../fixtures/reference/${folder}/contract.expected.json`, import.meta.url), "utf8",
));

describe("Contract Schema v0.1", () => {
  it.each(folders)("validates reference fixture %s with Zod and exported JSON Schema", async folder => {
    const contract = await load(folder);
    expect(contractSchema.safeParse(contract).success).toBe(true);
    const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
    addFormats(ajv);
    const validate = ajv.compile(exportContractJsonSchema());
    expect(validate(contract), JSON.stringify(validate.errors)).toBe(true);
  });

  it("exports deterministic draft-2020-12 schema", async () => {
    expect(JSON.stringify(exportContractJsonSchema())).toBe(JSON.stringify(exportContractJsonSchema()));
    const artifact = JSON.parse(await readFile(new URL("../schemas/contract.v0.1.schema.json", import.meta.url), "utf8"));
    expect(artifact).toEqual(exportContractJsonSchema());
  });

  it("freezes role/source enums and rejects the ambiguous legacy source demo", async () => {
    expect(ROLES).toEqual(["submit", "display", "filter", "pagination", "state", "auth"]);
    expect(SOURCES).toEqual(["prd", "demo-type", "demo-mock", "demo-binding", "convention", "api-doc"]);
    const contract = await load();
    contract.endpoints[0].request.fields[0].source = "demo";
    expect(contractSchema.safeParse(contract).success).toBe(false);
  });

  const invalidCases: [string, (contract: any) => void][] = [
    ["missing evidence", c => { delete c.endpoints[0].request.fields[0].evidence; }],
    ["nested missing evidence", c => { delete c.endpoints[0].response.fields[1].items.children[0].evidence; }],
    ["source/evidence mismatch", c => { c.endpoints[0].request.fields[0].source = "prd"; }],
    ["frontend using backend evidence", c => {
      Object.assign(c.endpoints[0].request.fields[0], {
        source: "api-doc", evidence: { type: "api-doc", document: "api.json", loc: "#/schema" },
      });
    }],
    ["confidence above one", c => { c.endpoints[0].request.fields[0].confidence = 1.1; }],
    ["unknown root property", c => { c.extra = true; }],
    ["unsupported version", c => { c.contractVersion = "0.2"; }],
    ["invalid hash", c => { c.meta.prdHash = "sha256:123"; }],
    ["missing timezone", c => { c.meta.generatedAt = "2026-11-03T11:00:00"; }],
    ["blank frontend description", c => { c.endpoints[0].request.fields[0].desc = " "; }],
    ["missing frontend usage", c => { c.endpoints[0].request.fields[0].usedAt = []; }],
    ["missing endpoint usage", c => { c.endpoints[0].usage = []; }],
    ["empty endpoint evidence", c => { c.endpoints[0].evidence = []; }],
    ["duplicate endpoint ID", c => {
      const second = structuredClone(c.endpoints[0]); second.path = "/other"; c.endpoints.push(second);
    }],
    ["duplicate method/path", c => {
      const second = structuredClone(c.endpoints[0]); second.id = "EP-002"; c.endpoints.push(second);
    }],
    ["duplicate field", c => { c.endpoints[0].request.fields.push(structuredClone(c.endpoints[0].request.fields[0])); }],
    ["duplicate nested field", c => {
      const children = c.endpoints[0].response.fields[1].items.children; children.push(structuredClone(children[0]));
    }],
    ["wrong enum type", c => { c.endpoints[0].request.fields[0].enum = ["one"]; }],
    ["duplicate enum value", c => { c.endpoints[0].request.fields[0].enum = [1, 1]; }],
    ["null enum without nullable", c => { c.endpoints[0].request.fields[0].enum = [null]; }],
    ["optional path parameter", c => {
      Object.assign(c.endpoints[0].request.fields[0], { location: "path", required: false });
    }],
    ["nullable path parameter", c => {
      Object.assign(c.endpoints[0].request.fields[0], { location: "path", nullable: true });
    }],
    ["response request location", c => { c.endpoints[0].response.fields[0].location = "query"; }],
    ["reversed usage line range", c => { c.endpoints[0].usage[0].loc = "L10-8"; }],
    ["reversed evidence line range", c => { c.endpoints[0].request.fields[0].evidence.loc = "L9-2"; }],
    ["invalid code line", c => { c.endpoints[0].request.fields[0].evidence.loc = "L0"; }],
    ["evidence directory traversal", c => { c.endpoints[0].request.fields[0].evidence.file = "../secret.vue"; }],
    ["absolute evidence path", c => { c.endpoints[0].request.fields[0].evidence.file = "C:/secret.vue"; }],
    ["object without children", c => { c.endpoints[0].request.fields[0].type = "object"; }],
    ["array without items", c => { c.endpoints[0].request.fields[0].type = "array"; }],
    ["wrong array item name", c => { c.endpoints[0].response.fields[1].items.name = "reward"; }],
    ["scalar with children", c => { c.endpoints[0].request.fields[0].children = []; }],
    ["reserved root name", c => { c.endpoints[0].request.fields[0].name = "$item"; }],
    ["unversioned extension", c => { c.extensions = { custom: true }; }],
  ];
  it.each(invalidCases)("rejects %s", async (_name, mutate) => {
    const contract = await load("case-02-list");
    mutate(contract);
    expect(contractSchema.safeParse(contract).success).toBe(false);
  });

  it("allows the same request key in distinct namespaces", async () => {
    const contract = await load();
    const field = structuredClone(contract.endpoints[0].request.fields[0]);
    field.location = "query";
    contract.endpoints[0].request.fields.push(field);
    expect(contractSchema.safeParse(contract).success).toBe(true);
  });

  it("represents unknown requirements as questions, not guessed fields", async () => {
    const contract = await load();
    contract.openQuestions.push("Should we require a token?");
    expect(contractSchema.parse(contract).endpoints[0].request.fields).toHaveLength(1);
  });

  it("supports traced union variants and nested arrays", async () => {
    const contract = await load();
    const original = structuredClone(contract.endpoints[0].response.fields[0]);
    const stringVariant = { ...original, name: "$variant", type: "string", enum: [], example: "10" };
    const intVariant = { ...original, name: "$variant", enum: [] };
    const union = { ...original, name: "$item", type: "union", variants: [intVariant, stringVariant] };
    contract.endpoints[0].response.fields = [{
      ...original, name: "values", type: "array",
      items: { ...original, name: "$item", type: "array", items: union },
    }];
    expect(contractSchema.safeParse(contract).success).toBe(true);
    union.variants[0].name = "invalid";
    expect(contractSchema.safeParse(contract).success).toBe(false);
  });

  it("uses the same schema for a backend contract without fabricated frontend usage", async () => {
    const contract = await load();
    contract.meta = {
      project: contract.meta.project, side: "backend", generatedAt: contract.meta.generatedAt,
      apiDocHash: contract.meta.prdHash,
    };
    const endpoint = contract.endpoints[0];
    const evidence = { type: "api-doc", document: "openapi.json", loc: "#/paths/~1reference~1sign" };
    endpoint.usage = [];
    endpoint.evidence = [evidence];
    for (const field of [...endpoint.request.fields, ...endpoint.response.fields]) {
      Object.assign(field, { source: "api-doc", evidence, usedAt: [], desc: "", parseConfidence: "low" });
    }
    endpoint.parseConfidence = "low";
    contract.extensions = { "x-review": { required: true } };
    expect(contractSchema.safeParse(contract).success).toBe(true);
    endpoint.request.fields[0].source = "demo-type";
    expect(contractSchema.safeParse(contract).success).toBe(false);
  });

  it("JSON Schema also rejects structurally untraced nested fields", async () => {
    const contract = await load("case-02-list");
    delete contract.endpoints[0].response.fields[1].items.children[0].evidence;
    const ajv = new Ajv2020();
    addFormats(ajv);
    expect(ajv.compile(exportContractJsonSchema())(contract)).toBe(false);
  });
});
