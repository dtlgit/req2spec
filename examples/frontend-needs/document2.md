# product-crud功能前后端接口契约差异报告

> 对比基准：前端 v0.1 sha256:36454ec2214afc8ff20260e8f44d44362d2cbf007b9cb1d3fdbe423533bd31bb vs 后端 v0.1 sha256:14150ee2a7cd3718b943ca223862820823bb0657c4402b8b16f9d31d32d1ae8f
> 来源时间：前端 2026-11-04T00:00:00Z；后端 2026-11-04T00:00:00Z
> 映射版本：sha256:8e533b556617d0db48971f58fd2d8db752a0e85f53fff642c077de77c2d6f593
> 结论：确定 P0 0 / P1 0 / P2 0；待复核 6（候选 P0 2）。需人工复核，不能据此认定可联调。

| 差异类型 | 数量（含候选） |
|---|---|
| MISSING_IN_BACKEND | 2 |
| TYPE_MISMATCH | 1 |
| NESTING_MISMATCH | 0 |
| REQUIRED_MISMATCH | 1 |
| ENUM_MISMATCH | 0 |
| SEMANTIC_GAP | 1 |
| NAMING_MISMATCH | 0 |
| EXTRA_IN_BACKEND | 1 |

文档2以前端接口需求契约为基准，对比后端参数和接口约定；不重新生成业务接口需求。

## 参数差异总览

| 编号 | 接口 | 方向 / 参数 | 差异 | 前端要求 | 后端声明 | 状态 |
|---|---|---|---|---|---|---|
| D-001 | EP-003 GET /\_\_proposal/menu1/read/need%3A3 | request / query:account\_id | 类型不一致：type | "string" | "int" | P0 待人工复核 |
| D-002 | EP-003 GET /\_\_proposal/menu1/read/need%3A3 | response / products\[\].product\_name | 后端缺失：fieldPath | "products\[\].product\_name" | null | P0 待人工复核 |
| D-003 | EP-002 GET /\_\_proposal/menu1/read/need%3A15 | response / list\[\] | 必填性不一致：required | true | false | P1 待人工复核 |
| D-004 | EP-003 GET /\_\_proposal/menu1/read/need%3A3 | response / products\[\].product\_id | 后端缺失：fieldPath | "products\[\].product\_id" | null | P1 待人工复核 |
| D-006 | EP-003 GET /\_\_proposal/menu1/read/need%3A3 | response / data.products\[\].product\_id | 后端额外字段：fieldPath | null | "data.products\[\].product\_id" | P2 待人工复核 |

## 契约差异总览

| 编号 | 接口 | 方向 / 参数 | 差异 | 前端要求 | 后端声明 | 状态 |
|---|---|---|---|---|---|---|
| D-005 | EP-003 GET /\_\_proposal/menu1/read/need%3A3 | 契约 / response.envelope | 语义约定缺口：response.envelope | false | true | P1 待人工复核 |

## P0 · 确定阻塞项

无已检测的确定项。

## P1 · 确定差异项

无已检测的确定项。

## P2 · 信息项

无已检测的确定项。

## 需人工复核

### D-001 类型不一致 ` query:account_id `

- **差异事实**：` GET /__proposal/menu1/read/need%3A3 ` · request ` type `：前端 ` "string" `，后端 ` "int" `。
- **依据**：[prd.md:L8](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:8>) · \| account\_id \| string \| 是 \| 账号ID \|；` synthetic-backend.json:#/paths/~1__proposal~1menu1~1read~1need%3A3/get/parameters/0/schema `
- **影响面**：[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · display（仅接口使用位置，字段访问行仍需补齐）；[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · filter（仅接口使用位置，字段访问行仍需补齐） 请求组装或提交校验预期的类型与后端声明不同，需检查转换、格式及精度。
- **建议改法（后端）**：将 query:account\_id 的声明及实际取值对齐为前端 string；若保留后端类型，明确范围、精度和兼容转换约定。
- **建议改法（前端）**：调整实际调用或渲染代码的类型处理；仅在兼容转换已实现且人工确认后登记转换。
- **人工复核**：候选 P0，不计入确定阻塞项；` FIELD_USAGE_NOT_PRECISE `，` LOW_CONFIDENCE_ENDPOINT `，` LOW_CONFIDENCE_FIELD `。

### D-002 后端缺失 ` products[].product_name `

- **差异事实**：` GET /__proposal/menu1/read/need%3A3 ` · response ` fieldPath `：前端 ` "products[].product_name" `，后端 ` null `。
- **依据**：[prd.md:L13](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:13>) · \| products\[\].product\_name \| string \| 是 \| 产品名称 \|
- **影响面**：[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · display 响应取值或渲染依赖的字段缺少后端定义，无法按前端契约对齐。
- **建议改法（后端）**：补充或明确 products\[\].product\_name: string，提供对应文档证据。
- **建议改法（前端）**：在影响位置确认 products\[\].product\_name 是否仍属必要输入/展示；若采用替代字段或服务端派生值，调整请求、绑定和校验后更新契约。
- **人工复核**：候选 P0，不计入确定阻塞项；` LOW_CONFIDENCE_ENDPOINT `。

### D-003 必填性不一致 ` list[] `

- **差异事实**：` GET /__proposal/menu1/read/need%3A15 ` · response ` required `：前端 ` true `，后端 ` false `。
- **依据**：[menu1.vue:L4](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:4>)；` synthetic-backend.json:#/paths/~1__proposal~1menu1~1read~1need%3A15/get/responses/200/content/application~1json/schema/properties/list/items `
- **影响面**：[menu1.vue:L25](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:25>) · menu1 · display 响应取值或渲染对字段是否存在的假设不同，需核对默认值和缺省分支。
- **建议改法（后端）**：明确 list\[\] 是否确需必填，以及缺参、缺字段时的默认值或错误行为。
- **建议改法（前端）**：在取值和渲染位置调整 list\[\] 的缺省处理，不将后端可缺字段断言为始终存在。
- **人工复核**：候选 P1，不计入确定阻塞项；` LOW_CONFIDENCE_ENDPOINT `，` REQUIREDNESS_NOT_DOCUMENTED `。

### D-004 后端缺失 ` products[].product_id `

- **差异事实**：` GET /__proposal/menu1/read/need%3A3 ` · response ` fieldPath `：前端 ` "products[].product_id" `，后端 ` null `。
- **依据**：[prd.md:L12](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:12>) · \| products\[\].product\_id \| string \| 是 \| 产品ID \|
- **影响面**：[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · filter 筛选取值依赖的字段缺少后端定义，无法按前端契约对齐。
- **建议改法（后端）**：补充或明确 products\[\].product\_id: string，提供对应文档证据。
- **建议改法（前端）**：在影响位置确认 products\[\].product\_id 是否仍属必要输入/展示；若采用替代字段或服务端派生值，调整请求、绑定和校验后更新契约。
- **人工复核**：候选 P1，不计入确定阻塞项；` LOW_CONFIDENCE_ENDPOINT `。

### D-005 语义约定缺口 ` response.envelope `

- **差异事实**：` GET /__proposal/menu1/read/need%3A3 ` ·  ` response.envelope `：前端 ` false `，后端 ` true `。
- **依据**：接口或全局约定记录，未附字段级证据。
- **影响面**：[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · display（仅接口使用位置，字段访问行仍需补齐）；[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · filter（仅接口使用位置，字段访问行仍需补齐） 响应取值或渲染的 response.envelope 约定不足或不同，边界行为待确认。
- **建议改法（后端）**：补齐 response.envelope 的 response.envelope 约定及边界示例，明确空值、分页总数、状态或错误处理中的对应行为。
- **建议改法（前端）**：在影响位置按确认后的 response.envelope 约定调整 response.envelope 的边界处理，并同步契约及测试。
- **人工复核**：候选 P1，不计入确定阻塞项；` LOW_CONFIDENCE_ENDPOINT `，` SEMANTICS_REQUIRE_REVIEW `。

### D-006 后端额外字段 ` data.products[].product_id `

- **差异事实**：` GET /__proposal/menu1/read/need%3A3 ` · response ` fieldPath `：前端 ` null `，后端 ` "data.products[].product_id" `。
- **依据**：` synthetic-backend.json:#/paths/~1__proposal~1menu1~1read~1need%3A3/get/responses/200/content/application~1json/schema/properties/data/properties/products/items/properties/product_id `
- **影响面**：[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · display（仅接口使用位置，字段访问行仍需补齐）；[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1 · filter（仅接口使用位置，字段访问行仍需补齐） 前端未声明依赖该字段；不据此断言已有代码受影响。
- **建议改法（后端）**：确认额外字段是否属于当前接口，保留向后兼容。
- **建议改法（前端）**：不使用的额外字段可忽略，不将其自动加入前端需求。
- **人工复核**：候选 P2，不计入确定阻塞项；` LOW_CONFIDENCE_ENDPOINT `。

## 匹配与来源边界

- EMBEDDINGS\_NOT\_PROVIDED: 只执行确定性匹配；语义相似度未运行，不用词形相似度冒充 embedding。
- FRONTEND\_CONVENTIONS\_ARE\_PROPOSALS: 未将未确认的全局建议当作后端缺陷。
- SOURCE\_OPEN\_QUESTION: PRD 未明确接口边界或路径，需结合 demo 使用位置形成待确认提案。
- SOURCE\_OPEN\_QUESTION: backend DELETE /\_\_proposal/menu1/delete/need%3A43 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1delete~1need%3A43/delete/requestBody/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: backend DELETE /\_\_proposal/menu1/delete/need%3A43 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1delete~1need%3A43/delete/responses/200/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: backend GET /\_\_proposal/menu1/read/need%3A15 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1read~1need%3A15/get/responses/200/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: backend GET /\_\_proposal/menu1/read/need%3A3 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1read~1need%3A3/get/responses/200/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: backend GET /\_\_proposal/menu1/read/need%3A3 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1read~1need%3A3/get/responses/200/content/application~1json/schema/properties/data)
- SOURCE\_OPEN\_QUESTION: backend PATCH /\_\_proposal/menu1/update/need%3A35 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1update~1need%3A35/patch/requestBody/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: backend PATCH /\_\_proposal/menu1/update/need%3A35 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1update~1need%3A35/patch/responses/200/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: backend POST /\_\_proposal/menu1/create/need%3A28 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1create~1need%3A28/post/requestBody/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: backend POST /\_\_proposal/menu1/create/need%3A28 BLANK\_DESCRIPTION: Field description is empty (\#/paths/~1\_\_proposal~1menu1~1create~1need%3A28/post/responses/200/content/application~1json/schema)
- SOURCE\_OPEN\_QUESTION: frontend GET /\_\_proposal/menu1/read/need%3A15 list 必填性仅来自 mock 样本，需后端确认。
- SOURCE\_OPEN\_QUESTION: frontend GET /\_\_proposal/menu1/read/need%3A15 list.$item 必填性仅来自 mock 样本，需后端确认。
- SOURCE\_OPEN\_QUESTION: frontend GET /\_\_proposal/menu1/read/need%3A3 products 必填性仅来自 mock 样本，需后端确认。
- SOURCE\_OPEN\_QUESTION: frontend GET /\_\_proposal/menu1/read/need%3A3 products.$item 必填性仅来自 mock 样本，需后端确认。

## 已确认的兼容转换

无已登记转换。

