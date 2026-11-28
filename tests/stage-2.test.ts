import path from "node:path";
import { mkdtemp, writeFile, mkdir, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { ingestPrd, parsePrd, isPublicAddress } from "../packages/prd-parser/src/index.js";
import { ingestDemo } from "../packages/demo-parser/src/index.js";
import { buildContract, renderContractMd, normalizeName } from "../packages/contract-builder/src/index.js";
import { contractSchema, type Field } from "../packages/contract-schema/src/index.js";
import { readTextFile, readDemoFiles } from "../packages/analysis-core/src/index.js";

const fixture = (name: string) => path.resolve("fixtures/stage-2", name);
const timestamp = "2026-11-03T12:00:00+08:00";
function flatten(fields: Field[]): Field[] {
  return fields.flatMap(field => [field, ...flatten(field.type === "object" ? field.children : field.type === "array" ? [field.items] : field.type === "union" ? field.variants : [])]);
}
async function temporary(files: Record<string, string>, callback: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "req2spec-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
      await writeFile(path.join(directory, name), text);
    }
    await callback(directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}
async function chain() {
  const prd = await ingestPrd({ path: path.join(fixture("typed-vue"), "prd.md") });
  const demo = await ingestDemo({ path: fixture("typed-vue") });
  return { prd, demo, contract: buildContract({ project: "typed-rewards", prd, demo, generatedAt: timestamp }) };
}

describe("PRD ingestion", () => {
  it("preserves flow/action/validation/exception sections without inventing prose fields", () => {
    const prd = parsePrd("# PRD\n## Flow\nChoose prize.\n## Submit\nSubmit.\n## Validation\nRequired phone.\n## Exception\nRetry.");
    expect(new Set(prd.sections.map(section => section.category))).toEqual(new Set(["unknown", "flow", "action", "validation", "exception"]));
    expect(prd.fields).toEqual([]);
    expect(prd.unknowns.some(item => item.includes("字段表"))).toBe(true);
  });
  it("parses explicit types, nested paths, enums and provenance", () => {
    const prd = parsePrd('## GET /list/\n### Response\n| Field | Type | Required | Description | Enum |\n|---|---|---|---|---|\n| list[].status | string | no | Status | ["ok","pending"] |');
    expect(prd.endpoints[0]?.path).toBe("/list/");
    expect(prd.fields[0]).toMatchObject({ path: ["list", "$item", "status"], direction: "response", type: "string", required: false, enum: ["ok", "pending"], evidence: { loc: "L5" } });
  });
  it("resets request/response context when switching top-level sections", () => {
    const prd = parsePrd("## POST /one\n### Request\nText\n## Entity\n| Field | Type |\n|---|---|\n| other | string |");
    expect(prd.fields[0]?.direction).toBe("unknown");
    expect(prd.fields[0]?.scope).toBe("Entity");
  });
  it.each(["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "172.16.0.1", "100.64.0.1", "::1", "fe80::1", "::ffff:8.8.8.8", "2001:db8::1"])("rejects nonpublic address %s", address => {
    expect(isPublicAddress(address)).toBe(false);
  });
  it("allows normal public unicast addresses", () => {
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });
  it.each(["http://127.0.0.1/prd", "http://[::1]/prd", "file:///etc/passwd", "https://user:password@example.com/"])("rejects unsafe URL %s", async url => {
    await expect(ingestPrd({ url })).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
  });
  it("rejects oversized and missing input files", async () => {
    expect(() => parsePrd("x".repeat(2 * 1024 * 1024 + 1))).toThrow("2 MiB");
    await expect(ingestPrd({ path: "does-not-exist.md" })).rejects.toMatchObject({ errorCode: "INPUT_NOT_FOUND" });
  });
});

describe("demo static analysis", () => {
  it("uses TS over mock, handles imported types and excludes unused fields", async () => {
    const { demo } = await chain();
    const id = demo.fields.find(field => field.path.join(".") === "rewards.$item.rewardId");
    expect(id).toMatchObject({ type: "number", source: "demo-type", evidence: { file: "src/models.ts", loc: "L2" } });
    expect(demo.fields.some(field => field.path.includes("internalUnused"))).toBe(false);
    expect(demo.fields.some(field => field.path.join(".") === "rewards.$item.detail.label")).toBe(true);
    expect(demo.routes[0]).toMatchObject({ path: "/home", component: "src/views/home.vue" });
    expect(demo.components[0]?.screen).toBe("/home");
    expect(demo.requests.map(hint => hint.key)).toContain("POST /select");
    expect(demo.fields.find(field => field.path[0] === "pageSize")).toMatchObject({ direction: "request", location: "query" });
  });
  it("preserves optionality of nested TS fields", async () => {
    const { demo } = await chain();
    expect(demo.fields.find(field => field.path.join(".") === "rewards.$item.detail")?.required).toBe(false);
  });
  it("extracts explicit HTML forms, options and DOM outputs, not visual labels", async () => {
    const demo = await ingestDemo({ path: fixture("static-html") });
    expect(demo.fields.find(field => field.scope.startsWith("html_form") && field.path[0] === "phone")).toMatchObject({ type: "string", required: true });
    expect(demo.fields.find(field => field.scope.startsWith("html_form") && field.path[0] === "platform")?.enum).toEqual(["ios", "android"]);
    expect(demo.fields.some(field => field.path[0] === "status")).toBe(true);
    expect(demo.fields.some(field => ["headers", "method", "unused"].includes(field.path[0]!))).toBe(false);
  });
  it("reports unsupported React without inferring its fields", async () => {
    await temporary({ "package.json": '{"dependencies":{"react":"19"}}', "app.tsx": "export default () => <p>{user.name}</p>" }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.frameworks).toContainEqual({ name: "react", supported: false, evidence: ["app.tsx", "package.json"] });
      expect(demo.fields).toEqual([]);
      expect(demo.unknowns.some(item => item.includes("二期"))).toBe(true);
    });
  });
  it("supports defineProps and normal data methods", async () => {
    await temporary({
      "props.vue": '<script setup lang="ts">\ndefineProps<{ title: string; hidden: number }>();\n</script>\n<template>{{ title }}</template>',
      "options.vue": '<script>\nexport default { data() { return { form: { phone: "123" } }; } };\n</script>\n<template><input v-model="form.phone"></template>',
      "runtime-props.vue": '<script>\nexport default { props: { heading: String } };\n</script>\n<template>{{ heading }}</template>',
    }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.fields.find(field => field.path[0] === "title")?.source).toBe("demo-type");
      expect(demo.fields.some(field => field.path[0] === "phone")).toBe(true);
      expect(demo.fields.some(field => field.path[0] === "hidden")).toBe(false);
      expect(demo.fields.find(field => field.path[0] === "heading")?.type).toBe("string");
    });
  });
  it("reports dynamic binding and request URLs", async () => {
    await temporary({ "app.vue": '<script setup>\nconst item = {};\nfetch(dynamicUrl);\n</script>\n<template>{{ item[key] }}</template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.requests).toEqual([]);
      expect(demo.unknowns.some(item => item.includes("动态索引"))).toBe(true);
      expect(demo.unknowns.some(item => item.includes("URL"))).toBe(true);
    });
  });
  it("does not execute input scripts or import dependencies", async () => {
    await temporary({ "app.vue": '<script setup>\nthrow new Error("must never execute");\nconst result = { title: "Static" };\n</script>\n<template>{{ result.title }}</template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.fields.find(field => field.path[0] === "title")?.example).toBe("Static");
    });
  });
  it("reports malformed scripts instead of trusting partial AST data", async () => {
    await temporary({ "app.vue": '<script setup>\nconst form = { phone: ; };\n</script>\n<template><input v-model="form.phone"></template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.unknowns.some(item => item.includes("JS/TS 语法错误"))).toBe(true);
      expect(demo.fields.every(field => field.source === "demo-binding")).toBe(true);
    });
  });
  it("ignores dependency/build directories and hashes deterministically", async () => {
    await temporary({ "app.html": '<input name="phone">', "node_modules/secret.json": "invalid", "dist/app.js": "invalid" }, async directory => {
      const one = await readDemoFiles(directory);
      const two = await readDemoFiles(directory);
      expect([...one.files.keys()]).toEqual(["app.html"]);
      expect(one.hash).toBe(two.hash);
    });
  });
  it("returns safe errors for nonexistent directories", async () => {
    await expect(ingestDemo({ path: "missing-demo" })).rejects.toMatchObject({ errorCode: "INPUT_NOT_FOUND" });
  });
  it("does not mistake formatting methods or array length for data fields", async () => {
    await temporary({ "app.vue": '<script setup>\nconst list = [{ price: 1.5 }];\n</script>\n<template>{{ list.length }}<div v-for="item in list">{{ item.price.toFixed(2) }}</div></template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.fields.some(field => field.path.includes("toFixed") || field.path.includes("length"))).toBe(false);
      expect(demo.fields.find(field => field.path.join(".") === "list.$item.price")?.type).toBe("number");
    });
  });
  it("extracts static Vue select enums", async () => {
    await temporary({ "app.vue": '<script setup>\nconst form = { platform: "ios" };\n</script>\n<template><select v-model="form.platform"><option value="ios">iOS</option><option value="android">Android</option></select></template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.fields.find(field => field.path[0] === "platform")?.enum).toEqual(["ios", "android"]);
    });
  });
  it("reads imported JSON mocks and mock-producing functions", async () => {
    await temporary({
      "data.json": '{"title":"JSON title","unused":"not-used"}',
      "mock.ts": 'export function createMock() { return { score: 3 }; }',
      "app.vue": '<script setup>\nimport data from "./data.json";\nimport { createMock } from "./mock";\nconst result = createMock();\n</script>\n<template>{{ data.title }}{{ result.score }}</template>',
    }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.fields.find(field => field.path[0] === "title")).toMatchObject({ source: "demo-mock", example: "JSON title", evidence: { file: "data.json" } });
      expect(demo.fields.find(field => field.path[0] === "score")).toMatchObject({ example: 3, evidence: { file: "mock.ts" } });
      expect(demo.fields.some(field => field.path[0] === "unused")).toBe(false);
    });
  });
  it("merges heterogeneous mock objects deeply instead of trusting the first row", async () => {
    await temporary({ "app.vue": '<script setup>\nconst list = [{ detail: { score: 1, label: "first" } }, { detail: { score: "unknown" } }];\n</script>\n<template><div v-for="item in list">{{ item.detail.score }}{{ item.detail.label }}</div></template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      expect(demo.fields.find(field => field.path.join(".") === "list.$item.detail.score")?.type).toBe("unknown");
      expect(demo.fields.find(field => field.path.join(".") === "list.$item.detail.label")?.required).toBe(false);
    });
  });
});

describe("contract build and rendering", () => {
  it("builds a valid traced contract and retains known call paths", async () => {
    const { contract } = await chain();
    expect(contractSchema.safeParse(contract).success).toBe(true);
    const select = contract.endpoints.find(endpoint => endpoint.path === "/select")!;
    expect(select.request.fields.map(field => field.name)).toEqual(["missing_in_demo", "selected_id"]);
    const selected = select.request.fields.find(field => field.name === "selected_id")!;
    expect(selected.desc).toBe("Selected reward identifier");
    expect(selected.extensions?.["x-original-path"]).toBe("selectedId");
    const missing = select.request.fields.find(field => field.name === "missing_in_demo")!;
    expect(missing.source).toBe("prd");
    expect(missing.extensions).toMatchObject({ "x-usage-inferred": true, "x-usage": [] });
  });
  it("does not inject unevidenced wrappers/pagination or mark generated drafts approved", async () => {
    const { contract } = await chain();
    expect(contract.extensions?.["x-frontend-status"]).toBe("pending-review");
    const names = contract.endpoints.flatMap(endpoint => flatten(endpoint.response.fields)).map(field => field.name);
    expect(names).not.toContain("code");
    expect(names).not.toContain("msg");
    expect(names).not.toContain("data");
  });
  it("is byte deterministic with supplied generatedAt", async () => {
    const first = await chain();
    const second = await chain();
    expect(JSON.stringify(first.demo)).toBe(JSON.stringify(second.demo));
    expect(JSON.stringify(first.contract)).toBe(JSON.stringify(second.contract));
    expect(renderContractMd({ contract: first.contract })).toBe(renderContractMd({ contract: second.contract }));
  });
  it("retains actual code usage and type evidence lines", async () => {
    const { contract } = await chain();
    for (const endpoint of contract.endpoints) for (const field of flatten([...endpoint.request.fields, ...endpoint.response.fields])) {
      expect(field.usedAt.length).toBeGreaterThan(0);
      const evidence = field.evidence;
      if (evidence.type === "demo") {
        const source = await readTextFile(path.join(fixture("typed-vue"), evidence.file));
        const line = Number(evidence.loc.slice(1).split("-")[0]);
        expect(line).toBeLessThanOrEqual(source.split(/\r?\n/).length);
        if (evidence.snippet) expect(source.split(/\r?\n/)[line - 1]?.trim()).toContain(evidence.snippet);
      }
    }
  });
  it("renders nested fields, local gaps and source locations without sprawling appendices", async () => {
    const { contract } = await chain();
    const markdown = renderContractMd({ contract });
    expect(markdown).not.toContain("附录");
    expect(markdown).toContain("**使用位置**");
    expect(markdown).toMatch(/\| 来源 \/ 使用位置 \||全部字段来源：/);
    expect(markdown).toContain("rewards\\[\\].detail.label");
    expect(markdown).toContain("src/models.ts:L2");
    expect(markdown).not.toContain("待前端审核");
    expect(markdown).toContain("**接口路径**：待后端确认");
    expect(markdown).not.toContain("/__proposal/");
    expect(markdown).toContain("**业务依据**");
  });
  it("renders clickable source line links when absolute roots are supplied", async () => {
    const { contract } = await chain();
    const markdown = renderContractMd({ contract, sourcePaths: { demoRoot: fixture("typed-vue"), prdFile: path.join(fixture("typed-vue"), "prd.md") } });
    const modelsPath = path.join(fixture("typed-vue"), "src/models.ts").replaceAll("\\", "/");
    expect(markdown).toContain(`(<${modelsPath}:2>)`);
    expect(markdown).toContain("[src/models.ts:L2]");
  });
  it.each([
    ["userID", "snake_case", "user_id"], ["user_id", "camelCase", "userId"],
    ["userID", "PascalCase", "UserId"], ["userID", "kebab-case", "user-id"], ["userID", "preserve", "userID"],
  ] as const)("normalizes %s using %s", (name, style, expected) => {
    expect(normalizeName(name, style)).toBe(expected);
  });
  it("escapes untrusted Markdown table and HTML text", async () => {
    const { contract } = await chain();
    contract.meta.project = "<script>alert(1)</script>|project";
    contract.endpoints.find(endpoint => endpoint.path === "/select")!.request.fields[0]!.desc = "x|y\n<img src=x>";
    const markdown = renderContractMd({ contract });
    expect(markdown).not.toContain("<script>");
    expect(markdown).not.toContain("<img");
    expect(markdown).toContain("x\\|y<br>&lt;img");
  });
  it("supports empty traced arrays without injecting guessed child properties", async () => {
    await temporary({ "app.vue": '<script setup>\nconst list = [];\n</script>\n<template><div v-for="item in list">{{ item.name }}</div></template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      const contract = buildContract({ project: "empty", prd: parsePrd("No fields."), demo, generatedAt: timestamp });
      expect(contractSchema.safeParse(contract).success).toBe(true);
      expect(contract.endpoints[0]?.openQuestions.some(item => item.includes("类型无法静态确定"))).toBe(true);
    });
  });
  it("keeps HTML select enums after merging actual request payloads", async () => {
    const demo = await ingestDemo({ path: fixture("static-html") });
    const contract = buildContract({ project: "html", prd: parsePrd("No fields."), demo, generatedAt: timestamp });
    expect(contract.endpoints.find(endpoint => endpoint.path === "/reserve")?.request.fields.find(field => field.name === "platform")?.enum).toEqual(["ios", "android"]);
  });
  it("keeps separate HTML form requests and fields", async () => {
    await temporary({ "app.html": '<form action="/one" method="post"><input name="one"></form>\n<form action="/two" method="post"><input name="two"></form>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      const contract = buildContract({ project: "forms", prd: parsePrd("No fields."), demo, generatedAt: timestamp });
      expect(contract.endpoints.find(endpoint => endpoint.path === "/one")?.request.fields.map(field => field.name)).toEqual(["one"]);
      expect(contract.endpoints.find(endpoint => endpoint.path === "/two")?.request.fields.map(field => field.name)).toEqual(["two"]);
    });
  });
  it("records naming collisions instead of merging unrelated fields silently", async () => {
    await temporary({ "app.vue": '<script setup>\nconst form = { userId: 1, user_id: "different" };\n</script>\n<template><input v-model="form.userId"><input v-model="form.user_id"></template>' }, async directory => {
      const demo = await ingestDemo({ path: directory });
      const contract = buildContract({ project: "collision", prd: parsePrd("No fields."), demo, generatedAt: timestamp });
      expect(contractSchema.safeParse(contract).success).toBe(true);
      expect(contract.endpoints[0]?.openQuestions.some(item => item.includes("命名归一冲突"))).toBe(true);
    });
  });
  it.each(["case-01-sign", "case-02-list", "case-03-reservation"])("runs reference generation for %s (not historical acceptance)", async name => {
    const base = path.resolve("fixtures/reference", name);
    const prd = parsePrd(await readFile(path.join(base, "prd.md"), "utf8"));
    const demo = await ingestDemo({ path: path.join(base, "demo") });
    const contract = buildContract({ project: name, prd, demo, generatedAt: timestamp });
    expect(contract.endpoints.length).toBeGreaterThan(0);
    expect(contractSchema.safeParse(contract).success).toBe(true);
    expect(renderContractMd({ contract })).toMatch(/\| 来源 \/ 使用位置 \||全部字段来源：/);
  });
});
