import path from "node:path";
import { describe, expect, it } from "vitest";
import { ingestPrd, parsePrd } from "../packages/prd-parser/src/index.js";
import { analyzeDemoSnapshot, ingestDemo } from "../packages/demo-parser/src/index.js";
import { buildContract, renderContractMd } from "../packages/contract-builder/src/index.js";
import { inferOperation, sha256 } from "../packages/analysis-core/src/index.js";

const base = path.resolve("fixtures/stage-2/product-crud");
async function productContract() {
  return buildContract({ project: "product-crud", prd: await ingestPrd({ path: path.join(base, "prd.md") }),
    demo: await ingestDemo({ path: path.join(base, "demo") }), generatedAt: "2026-11-04T00:00:00Z" });
}
async function inlineDemo(text: string, file = "menu.vue") {
  return analyzeDemoSnapshot({ files: new Map([[file, text]]), hash: sha256(text) });
}

describe("frontend business API requirements", () => {
  it.each(["产品管理", "产品管理功能"])("renders the document 1 feature title for %s without a duplicate suffix", async project => {
    const contract = await productContract();
    contract.meta.project = project;
    expect(renderContractMd({ contract }).split("\n")[0]).toBe("# 产品管理功能前端接口需求说明书 v0.1");
  });
  it("recognizes CRUD without requiring HTTP paths in PRD", async () => {
    const prd = await ingestPrd({ path: path.join(base, "prd.md") });
    expect(prd.endpoints).toEqual([]);
    expect(prd.needs?.map(need => need.operation)).toEqual(["read", "read", "create", "update", "delete"]);
    expect(prd.fields.find(field => field.path[0] === "account_id")).toMatchObject({ scope: prd.needs![0]!.key, direction: "request" });
    expect(inferOperation("submitForm")).toBeUndefined();
  });
  it.each([
    ["导入产品", "import"], ["exportProducts", "export"], ["上传附件", "upload"], ["downloadFile", "download"],
    ["用户登录", "auth"], ["refreshToken", "auth"], ["审批订单", "action"], ["disableProduct", "action"],
    ["重试生成任务", "action"], ["startJob", "action"], ["批量删除产品", "delete"],
    ["查询审批记录", "read"], ["getImportProgress", "read"], ["导出查询结果", "export"],
  ])("recognizes business intent %s as %s", (name, operation) => {
    expect(inferOperation(name)).toBe(operation);
  });
  it("classifies PRD business and parameter sections rather than marking everything unknown", async () => {
    const prd = await ingestPrd({ path: path.join(base, "prd.md") });
    expect(prd.sections.filter(section => section.heading === "查询产品筛选项").every(section => section.category === "query")).toBe(true);
    expect(prd.sections.filter(section => section.heading === "新增产品").every(section => section.category === "action")).toBe(true);
    expect(prd.sections.filter(section => section.heading === "请求参数").every(section => section.category === "request")).toBe(true);
    expect(prd.sections.filter(section => section.heading === "响应参数").every(section => section.category === "response")).toBe(true);
    expect(parsePrd("# 没有明确语义的标题").sections[0]?.category).toBe("unknown");
  });
  it("does not turn a document title or a workflow heading into an API requirement", () => {
    const prd = parsePrd("# 产品查询\n## 导入流程\n## 导入产品\n### 请求示例\n## 查询导入进度");
    expect(prd.needs?.map(need => need.name)).toEqual(["导入产品", "查询导入进度"]);
    expect(prd.sections.find(section => section.heading === "导入流程")?.category).toBe("flow");
  });
  it.each([
    ["导入产品", "import", "POST"], ["导出产品", "export", "GET"], ["审批产品", "action", "POST"],
    ["用户登录", "auth", "POST"], ["上传附件", "upload", "POST"], ["下载附件", "download", "GET"],
  ])("keeps %s requirements and local evidence together", async (name, operation, method) => {
    const prd = parsePrd(`## ${name}
${name}用于菜单1对应业务操作。
### 请求参数
| 参数 | 类型 | 必填 | 说明 | 示例 |
|---|---|---|---|---|
| account_id | string | 是 | 账号ID | A001 |
### 响应参数
| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| success | boolean | 是 | 执行结果 |`);
    const demo = await inlineDemo(`<section aria-label="菜单1"><form method="${method}" action="/${operation}-product" aria-label="${name}">
<input name="account_id" aria-label="账号ID" required></form></section>`, "menu.html");
    const contract = buildContract({ project: "业务操作", prd, demo });
    const endpoint = contract.endpoints[0]!;
    expect(endpoint.name).toBe(name);
    expect(endpoint.extensions?.["x-operation"]).toBe(operation);
    expect(endpoint.request.fields[0]?.example).toBe("A001");
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("**业务依据**");
    expect(markdown).toContain("**使用位置**");
    expect(markdown).toContain(`| 业务操作 | ${name}`);
    expect(markdown).not.toContain("## 查询接口");
    expect(markdown).not.toContain("unknown");
    expect(markdown).not.toContain("全局契约约定");
    expect(markdown).not.toContain("人工审核");
    expect(markdown).not.toContain("附录");
    expect(markdown).not.toContain("前端假设");
    expect(markdown).toContain('"account_id": "A001"');
  });
  it("separates product options, list query and mutations with meaningful names", async () => {
    const contract = await productContract();
    expect(contract.endpoints.map(endpoint => endpoint.name).sort()).toEqual(
      ["查询产品筛选项", "查询产品列表", "新增产品", "修改产品", "删除产品"].sort());
    const options = contract.endpoints.find(endpoint => endpoint.name === "查询产品筛选项")!;
    expect(options.method).toBe("GET");
    expect(options.extensions?.["x-purpose"]).toBe("菜单1 · 产品选择框");
    expect(options.request.fields.map(field => field.name)).toEqual(["account_id"]);
    expect(options.request.fields[0]?.extensions).toMatchObject({ "x-usage-inferred": true, "x-usage": [] });
    expect(options.request.fields[0]?.confidence).toBeLessThan(0.7);
    const list = contract.endpoints.find(endpoint => endpoint.name === "查询产品列表")!;
    expect(list.method).toBe("GET");
    expect(list.request.fields.map(field => field.name)).toEqual(["page", "product_id"]);
    expect(list.response.fields.map(field => field.name)).toEqual(["list"]);
    expect(list.extensions?.["x-purpose"]).toBe("菜单1 · 产品列表");
    expect(contract.endpoints.find(endpoint => endpoint.name === "新增产品")?.method).toBe("POST");
    expect(contract.endpoints.find(endpoint => endpoint.name === "修改产品")?.method).toBe("PATCH");
    expect(contract.endpoints.find(endpoint => endpoint.name === "删除产品")?.method).toBe("DELETE");
    for (const name of ["新增产品", "修改产品", "删除产品"]) {
      expect(contract.endpoints.find(endpoint => endpoint.name === name)?.extensions?.["x-purpose"]).toBe(`菜单1 · ${name}表单`);
    }
  });
  it("renders CRUD, purposes and valid nested examples without invented wrappers", async () => {
    const contract = await productContract();
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("## 查询接口");
    expect(markdown).toContain("## 新增接口");
    expect(markdown).toContain("## 修改接口");
    expect(markdown).toContain("## 删除接口");
    expect(markdown).toContain("**作用**");
    expect(markdown).toContain("**响应结构示例**");
    expect(markdown).toContain("PRD 要求，Demo 未实现");
    expect(markdown).not.toContain("need:3查询筛选");
    expect(markdown).not.toContain("产品列表列表");
    expect(markdown).not.toContain("全局契约约定");
    expect(markdown).not.toContain("人工审核");
    expect(markdown).not.toContain("附录");
    expect(markdown).not.toContain("路径可信度");
    expect(markdown).not.toContain("必填性未知，暂记 false");
    expect(markdown).toContain("| 参数 | 类型 | 必返 |");
    expect(markdown).toContain("| products | array | 待确认 |");
    expect(markdown).toContain("| products\\[\\].product_name | string | 是 |");
    for (const endpoint of contract.endpoints) {
      const heading = `### ${endpoint.id} ${endpoint.name}`;
      expect(markdown.split(heading)).toHaveLength(2);
      const section = markdown.split(heading)[1]!.split("\n### ")[0]!.split("\n## ")[0]!;
      expect(section).toContain("**业务依据**");
      expect(section).toContain("**使用位置**");
    }
    const examples = [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!));
    expect(examples).toContainEqual({ account_id: "账号ID示例" });
    expect(examples).toContainEqual({ products: [{ product_id: "P001", product_name: "产品A" }] });
    expect(examples).toContainEqual({ product_name: "产品名称示例" });
    expect(examples).toContainEqual({ page: 1, product_id: "" });
    expect(examples.some(example => "code" in example || "msg" in example || "data" in example)).toBe(false);
  });
  it("does not manufacture a submit API for standalone list pagination", async () => {
    const base = path.resolve("fixtures/reference/case-02-list");
    const contract = buildContract({ project: "pagination", prd: await ingestPrd({ path: path.join(base, "prd.md") }),
      demo: await ingestDemo({ path: path.join(base, "demo") }) });
    expect(contract.endpoints.every(endpoint => endpoint.method === "GET")).toBe(true);
    expect(contract.endpoints.some(endpoint => endpoint.request.fields.some(field => field.name === "page"))).toBe(true);
    expect(contract.endpoints.find(endpoint => endpoint.name === "List")?.extensions?.["x-prd-only"]).toBe(true);
  });
  it("preserves unknown POST intent instead of calling it create", async () => {
    const base = path.resolve("fixtures/stage-2/typed-vue");
    const contract = buildContract({ project: "unknown-action", prd: parsePrd("待确认提交用途"),
      demo: await ingestDemo({ path: base }) });
    expect(contract.endpoints.find(endpoint => endpoint.path === "/select")?.extensions?.["x-operation"]).toBe("other");
  });
  it("does not choose between ambiguous PRD needs or inject their request fields", async () => {
    const prd = parsePrd(["甲", "乙"].map(name => `## 查询${name}选项
### 请求参数
| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| account_id | string | 是 | 账号ID |
### 响应参数
| 字段 | 类型 | 说明 |
|---|---|---|
| products[].product_id | string | 产品ID |`).join("\n"));
    const demo = await inlineDemo(`<script setup>
const products = [{ productId: "P001" }];
</script>
<template>
<section aria-label="菜单1"><select aria-label="产品">
<option v-for="product in products" :value="product.productId">{{ product.productId }}</option>
</select></section>
</template>`);
    const contract = buildContract({ project: "ambiguous", prd, demo });
    expect(contract.endpoints).toHaveLength(3);
    const observed = contract.endpoints.filter(endpoint => !endpoint.extensions?.["x-prd-only"]);
    expect(observed).toHaveLength(1);
    expect(observed[0]!.request.fields).toEqual([]);
    expect(observed[0]!.name).not.toBe("查询甲选项");
    expect(observed[0]!.name).not.toBe("查询乙选项");
    const required = contract.endpoints.filter(endpoint => endpoint.extensions?.["x-prd-only"]);
    expect(required.map(endpoint => endpoint.name).sort()).toEqual(["查询乙选项", "查询甲选项"].sort());
    expect(required.every(endpoint => endpoint.usage.length === 0 &&
      endpoint.request.fields.some(field => field.name === "account_id"))).toBe(true);
  });
  it("keeps separate option sources on one page without predesigned PRD APIs", async () => {
    const demo = await inlineDemo(`<script setup>
const products = [{ id: "P001", name: "产品A" }];
const accounts = [{ id: "A001", name: "账号A" }];
</script>
<template>
<section aria-label="菜单1">
<select aria-label="产品"><option v-for="product in products" :value="product.id">{{ product.name }}</option></select>
<select aria-label="账号"><option v-for="account in accounts" :value="account.id">{{ account.name }}</option></select>
</section>
</template>`);
    const contract = buildContract({ project: "independent-options", prd: parsePrd("产品和账号选择"), demo });
    expect(contract.endpoints.map(endpoint => endpoint.name).sort()).toEqual(["查询产品筛选项", "查询账号筛选项"]);
    expect(contract.endpoints.map(endpoint => endpoint.extensions?.["x-purpose"]).sort())
      .toEqual(["菜单1 · 产品选择框", "菜单1 · 账号选择框"]);
    expect(contract.endpoints.map(endpoint => endpoint.response.fields.map(field => field.name)).sort())
      .toEqual([["accounts"], ["products"]]);
  });
  it("uses named HTML forms as mutation purposes", async () => {
    const demo = await inlineDemo(`<section aria-label="菜单1">
<form action="/create-product" method="POST" aria-label="新增产品">
<input name="product_name" aria-label="产品名称" required>
</form></section>`, "menu.html");
    const contract = buildContract({ project: "html-form", prd: parsePrd("新增产品"), demo });
    expect(contract.endpoints).toHaveLength(1);
    expect(contract.endpoints[0]!.extensions?.["x-purpose"]).toBe("菜单1 · 新增产品表单");
    expect(contract.endpoints[0]!.extensions?.["x-operation"]).toBe("create");
  });
  it("shows methods and clearly proposed transport details on each API", async () => {
    const contract = await productContract();
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("| 请求方式 |");
    expect(markdown.match(/\*\*请求方式\*\*/g)).toHaveLength(5);
    expect(markdown.match(/\*\*请求格式\*\*/g)).toHaveLength(5);
    for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
      expect(markdown).toContain(`**请求方式**：${method}（建议，待后端确认）`);
    }
    expect(markdown).toContain("Content-Type: application/json（待后端确认）");
    expect(markdown).toContain("URL 查询参数（query）");
    expect(markdown).toContain("非 JSON 请求体");
    expect(markdown).toContain("?page=1&product_id=");
  });
  it("preserves query and JSON body separately on a POST call", async () => {
    const demo = await inlineDemo(`<script setup>
const filters = { accountId: "A&001" };
const product = { productName: "产品A" };
request({ url: "/create-product", method: "POST", params: filters, data: JSON.stringify(product),
  headers: { "content-type": "application/json" } });
</script><template><input v-model="product.productName"></template>`);
    const contract = buildContract({ project: "json-post", prd: parsePrd("新增产品"), demo });
    const endpoint = contract.endpoints[0]!;
    expect(endpoint.request.fields.map(field => [field.name, field.location])).toEqual([
      ["product_name", "body"], ["account_id", "query"],
    ]);
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("**请求方式**：POST（Demo 源码声明");
    expect(markdown).toContain("**请求格式**：URL 查询参数（query）；JSON 请求体，Content-Type: application/json");
    expect(markdown).toContain("**请求示例（JSON 请求体）**");
    expect(markdown).toContain("POST /create-product?account_id=A%26001");
    expect(markdown).not.toContain("application/json（待后端确认）");
  });
  it.each([
    ["", "表单请求体，Content-Type: application/x-www-form-urlencoded"],
    ['enctype="multipart/form-data"', "multipart 表单（文件及普通字段），Content-Type: multipart/form-data"],
    ['enctype="text/plain"', "请求体格式不在支持范围（仅 JSON、表单、multipart、text/xml），Content-Type: text/plain"],
  ])("reads native HTML form encoding %s", async (attribute, expected) => {
    const demo = await inlineDemo(`<form action="/create-product" method="POST" ${attribute}>
<input name="name" required></form>`, "menu.html");
    const markdown = renderContractMd({ contract: buildContract({ project: "form", prd: parsePrd("新增产品"), demo }) });
    expect(markdown).toContain(expected);
    expect(markdown).not.toContain("JSON 请求体，Content-Type: application/json");
    if (!attribute) expect(markdown).toContain("**请求示例（表单编码后的请求体）**");
    else expect(markdown).toContain("以上 JSON 仅展示参数结构");
  });
  it.each([
    ['JSON.stringify({ name: "A" })', "JSON 请求体"],
    ['new URLSearchParams({ name: "A" })', "表单请求体"],
    ['new URLSearchParams({ name: "A" }).toString()', "表单请求体"],
    ['new FormData()', "multipart 表单（文件及普通字段）"],
    ['"plain body"', "请求体编码待确认"],
  ])("recognizes explicit serializer %s without inventing a Content-Type", async (body, expected) => {
    const demo = await inlineDemo(`<script setup>
const data = ${body};
fetch("/submit", { method: "POST", body: data });
</script><template><div></div></template>`);
    const markdown = renderContractMd({ contract: buildContract({ project: "serializer", prd: parsePrd("提交"), demo }) });
    expect(markdown).toContain(`**请求格式**：${expected}，Content-Type 未明确`);
    expect(markdown).not.toContain("Content-Type: application/json");
  });
  it("does not infer JSON encoding from a POST method and a plain object", async () => {
    const demo = await inlineDemo(`<script setup>
const form = { name: "A" };
api.post("/submit", form);
</script><template><input v-model="form.name"></template>`);
    const markdown = renderContractMd({ contract: buildContract({ project: "custom-client", prd: parsePrd("提交"), demo }) });
    expect(markdown).toContain("**请求格式**：请求体编码待确认，Content-Type 未明确");
    expect(markdown).toContain("以上 JSON 仅展示参数结构");
    expect(markdown).not.toContain("**请求示例（JSON 请求体）**");
  });
  it("reads Content-Type from the third argument rather than treating config as business parameters", async () => {
    const demo = await inlineDemo(`<script setup>
api.post("/submit", { name: "A" }, { params: { accountId: "A001" }, headers: { "Content-Type": "application/json" } });
</script><template><div></div></template>`);
    const contract = buildContract({ project: "config", prd: parsePrd("提交"), demo });
    expect(contract.endpoints[0]!.request.fields.map(field => [field.name, field.location])).toEqual([
      ["name", "body"], ["account_id", "query"],
    ]);
    expect(renderContractMd({ contract })).toContain("JSON 请求体，Content-Type: application/json");
  });
  it("keeps DELETE config params in query, not in the request body", async () => {
    const demo = await inlineDemo(`<script setup>
api.delete("/product", { params: { productId: "P001" } });
</script><template><div></div></template>`);
    const contract = buildContract({ project: "delete", prd: parsePrd("删除产品"), demo });
    expect(contract.endpoints[0]!.request.fields[0]).toMatchObject({ name: "product_id", location: "query" });
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain("DELETE /product?product_id=P001");
    expect(markdown).toContain("Demo 未声明请求体");
  });
  it("retains conflicting formats on the same endpoint instead of selecting one", async () => {
    const demo = await ingestDemo({ path: path.resolve("fixtures/stage-2/static-html") });
    const contract = buildContract({ project: "conflict", prd: parsePrd("预约"), demo });
    const markdown = renderContractMd({ contract });
    expect(contract.endpoints.find(endpoint => endpoint.path === "/reserve")!.extensions?.["x-request-formats"]).toHaveLength(2);
    expect(markdown).toContain("不同来源的格式声明不一致，待确认");
    expect(markdown).toContain("Content-Type: application/json");
    expect(markdown).toContain("Content-Type: application/x-www-form-urlencoded");
    expect(markdown).not.toContain("**请求示例（JSON 请求体）**");
  });
  it("compares explicit PRD format evidence without taking response Content-Type as request metadata", async () => {
    const prd = parsePrd(`## POST /submit
### 请求参数
Content-Type: application/x-www-form-urlencoded
### 响应参数
Content-Type: application/json`);
    expect(prd.endpoints[0]!.requestFormat?.contentType).toBe("application/x-www-form-urlencoded");
    const demo = await inlineDemo(`<script setup>
fetch("/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "A" }) });
</script><template><div></div></template>`);
    const markdown = renderContractMd({ contract: buildContract({ project: "prd-format", prd, demo }) });
    expect(markdown).toContain("不同来源的格式声明不一致，待确认");
    expect(markdown).toContain("[prd.md:");
  });
  it("does not invent serialization for array query parameters", async () => {
    const demo = await inlineDemo(`<script setup>
api.get("/products", { params: { ids: ["P001", "P002"] } });
</script><template><div></div></template>`);
    const markdown = renderContractMd({ contract: buildContract({ project: "array-query", prd: parsePrd("查询产品"), demo }) });
    expect(markdown).toContain("URL 序列化规则待确认");
    expect(markdown).not.toContain("GET /products?");
  });
  it("resolves static fetch options and does not mislabel a POST as GET", async () => {
    const demo = await inlineDemo(`<script setup>
const method = "POST";
const options = { method, body: JSON.stringify({ name: "A" }) };
fetch("/submit", options);
</script><template><div></div></template>`);
    expect(demo.requests[0]?.method).toBe("POST");
    expect(demo.requests[0]?.requestFormat?.encoding).toBe("json");
  });
  it.each(['fetch("/submit", options)', 'fetch("/submit", { method: dynamicMethod })'])(
    "keeps unresolved HTTP configuration explicit for %s", async expression => {
      const demo = await inlineDemo(`<script setup>${expression};</script><template><div></div></template>`);
      expect(demo.requests).toEqual([]);
      expect(demo.unknowns.some(question => question.includes("动态表达式"))).toBe(true);
    });
  it("marks multipart file content as unknown rather than pretending it is a string", async () => {
    const demo = await inlineDemo(`<form action="/upload" method="POST" enctype="multipart/form-data">
<input type="file" name="attachment" required></form>`, "upload.html");
    const contract = buildContract({ project: "upload", prd: parsePrd("上传附件"), demo });
    expect(contract.endpoints[0]!.request.fields[0]!.type).toBe("unknown");
    expect(renderContractMd({ contract })).toContain("文件为二进制 part");
  });
  it("flags a Content-Type that contradicts an explicit serializer", async () => {
    const demo = await inlineDemo(`<script setup>
fetch("/submit", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: JSON.stringify({ name: "A" }) });
</script><template><div></div></template>`);
    const markdown = renderContractMd({ contract: buildContract({ project: "conflict", prd: parsePrd("提交"), demo }) });
    expect(markdown).toContain("Content-Type 与请求体序列化方式不一致，待确认");
    expect(markdown).not.toContain("**请求示例（JSON 请求体）**");
  });
  it("keeps JSON examples valid when strings contain Markdown fences or HTML", async () => {
    const contract = await productContract();
    const endpoint = contract.endpoints.find(endpoint => endpoint.name === "新增产品")!;
    endpoint.request.fields[0]!.example = "```\n<script>test</script>&";
    const markdown = renderContractMd({ contract });
    const block = /````json\n([\s\S]*?)\n````/.exec(markdown);
    expect(block).not.toBeNull();
    expect(block![1]).not.toContain("<script>");
    expect(JSON.parse(block![1]!)).toEqual({ product_name: "```\n<script>test</script>&" });
  });
  it("does not emit an example that contradicts an explicit enum", async () => {
    const contract = await productContract();
    const field = contract.endpoints.find(endpoint => endpoint.name === "新增产品")!.request.fields[0]!;
    field.enum = ["有效产品"];
    field.example = "枚举之外的旧样本";
    const markdown = renderContractMd({ contract });
    expect(markdown).toContain('"product_name": "有效产品"');
    expect(markdown).not.toContain("枚举之外的旧样本");
  });
});
