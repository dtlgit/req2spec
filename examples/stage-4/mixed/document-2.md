# synthetic-stage-4 接口差异报告

> 对比基准：前端 v0.1 sha256:c0a061d301fece3826b626f5cabeebd4a577b696b06390a1eff5e8602a9b8b7a vs 后端 v0.1 sha256:e9ad35dec3e4b9b489dfd6de0ae881ca05f47c716eb1ad5634391edbae6194e1
> 来源时间：前端 2026-11-04T09:00:00+08:00；后端 2026-11-04T09:00:00+08:00
> 映射版本：sha256:711cba5ef863e5ffa7c5c0a8a338ae1c914355196f5d158ba5b081dabb56f123
> 结论：确定 P0 6 / P1 2 / P2 1；待复核 2（候选 P0 0）。需先修确定 P0。

| 差异类型 | 数量（含候选） |
|---|---|
| MISSING_IN_BACKEND | 3 |
| TYPE_MISMATCH | 1 |
| NESTING_MISMATCH | 2 |
| REQUIRED_MISMATCH | 1 |
| ENUM_MISMATCH | 1 |
| SEMANTIC_GAP | 1 |
| NAMING_MISMATCH | 1 |
| EXTRA_IN_BACKEND | 1 |

## P0 · 确定阻塞项

### D-001 嵌套层级不一致 ` items[].id `

- **差异事实**：` POST /rewards ` · response ` fieldPath `：前端 ` "items[].id" `，后端 ` "items.id" `。
- **依据**：` demo/rewards.vue:L8 `；` synthetic-stage-4.openapi.json:#/properties/id `
- **影响面**：` demo/rewards.vue:L8 ` · rewards · display 响应取值或渲染中的对象访问或数组遍历与后端层级不一致。
- **建议改法（后端）**：对齐 items\[\].id 的数组/对象层级和子字段路径，提供真实结构示例；不要仅通过改名掩盖层级差异。
- **建议改法（前端）**：在影响位置按确认后的真实结构调整 items\[\].id 的对象访问、数组遍历和空集合处理，并同步类型声明。

### D-002 嵌套层级不一致 ` items `

- **差异事实**：` POST /rewards ` · response ` type `：前端 ` "array" `，后端 ` "object" `。
- **依据**：` demo/rewards.vue:L8 `；` synthetic-stage-4.openapi.json:#/properties/items `
- **影响面**：` demo/rewards.vue:L8 ` · rewards · display 响应取值或渲染中的对象访问或数组遍历与后端层级不一致。
- **建议改法（后端）**：对齐 items 的数组/对象层级和子字段路径，提供真实结构示例；不要仅通过改名掩盖层级差异。
- **建议改法（前端）**：在影响位置按确认后的真实结构调整 items 的对象访问、数组遍历和空集合处理，并同步类型声明。

### D-003 类型不一致 ` points `

- **差异事实**：` POST /rewards ` · response ` type `：前端 ` "int" `，后端 ` "string" `。
- **依据**：` demo/rewards.vue:L7 `；` synthetic-stage-4.openapi.json:#/properties/points `
- **影响面**：` demo/rewards.vue:L7 ` · rewards · display 响应取值或渲染预期的类型与后端声明不同，需检查转换、格式及精度。
- **建议改法（后端）**：将 points 的声明及实际取值对齐为前端 int；若保留后端类型，明确范围、精度和兼容转换约定。
- **建议改法（前端）**：调整实际调用或渲染代码的类型处理；仅在兼容转换已实现且人工确认后登记转换。

### D-004 必填性不一致 ` body:token `

- **差异事实**：` POST /rewards ` · request ` required `：前端 ` false `，后端 ` true `。
- **依据**：` demo/rewards.vue:L3 `；` synthetic-stage-4.openapi.json:#/properties/token `
- **影响面**：` demo/rewards.vue:L3 ` · rewards · submit 请求组装或提交校验对字段是否存在的假设不同，需核对默认值和缺省分支。
- **建议改法（后端）**：明确 body:token 是否确需必填，以及缺参、缺字段时的默认值或错误行为。
- **建议改法（前端）**：在请求组装和提交校验位置调整 body:token 的必填校验、默认值或省略规则。

### D-005 后端缺失 ` body:sign_date `

- **差异事实**：` POST /rewards ` · request ` fieldPath `：前端 ` "body:sign_date" `，后端 ` null `。
- **依据**：` demo/rewards.vue:L2 `
- **影响面**：` demo/rewards.vue:L2 ` · rewards · submit 请求组装或提交校验依赖的字段缺少后端定义，无法按前端契约对齐。
- **建议改法（后端）**：补充或明确 body:sign\_date: string，提供对应文档证据。
- **建议改法（前端）**：在影响位置确认 body:sign\_date 是否仍属必要输入/展示；若采用替代字段或服务端派生值，调整请求、绑定和校验后更新契约。

### D-006 后端缺失 ` prize_name `

- **差异事实**：` POST /rewards ` · response ` fieldPath `：前端 ` "prize_name" `，后端 ` null `。
- **依据**：` demo/rewards.vue:L6 `
- **影响面**：` demo/rewards.vue:L6 ` · rewards · display 响应取值或渲染依赖的字段缺少后端定义，无法按前端契约对齐。
- **建议改法（后端）**：补充或明确 prize\_name: string，提供对应文档证据。
- **建议改法（前端）**：在影响位置确认 prize\_name 是否仍属必要输入/展示；若采用替代字段或服务端派生值，调整请求、绑定和校验后更新契约。

## P1 · 确定差异项

### D-008 枚举不一致 ` status `

- **差异事实**：` POST /rewards ` · response ` enum `：前端 ` ["done","new"] `，后端 ` ["new"] `。
- **依据**：` demo/rewards.vue:L9 `；` synthetic-stage-4.openapi.json:#/properties/status `
- **影响面**：` demo/rewards.vue:L9 ` · rewards · display 响应取值或渲染依赖的枚举范围不同，状态分支或选项可能无法覆盖。
- **建议改法（后端）**：对齐 status 的完整枚举及每个值的业务含义，覆盖前端依赖的状态分支，不仅修改展示文案。
- **建议改法（前端）**：在 status 的状态分支和筛选选项中对齐枚举，保留未知值兜底。

### D-010 后端缺失 ` query:status_query `

- **差异事实**：` POST /rewards ` · request ` fieldPath `：前端 ` "query:status_query" `，后端 ` null `。
- **依据**：` demo/rewards.vue:L4 `
- **影响面**：` demo/rewards.vue:L4 ` · rewards · filter 请求组装或提交校验依赖的字段缺少后端定义，无法按前端契约对齐。
- **建议改法（后端）**：补充或明确 query:status\_query: string，提供对应文档证据。
- **建议改法（前端）**：在影响位置确认 query:status\_query 是否仍属必要输入/展示；若采用替代字段或服务端派生值，调整请求、绑定和校验后更新契约。

## P2 · 信息项

### D-011 后端额外字段 ` audit_id `

- **差异事实**：` POST /rewards ` · response ` fieldPath `：前端 ` null `，后端 ` "audit_id" `。
- **依据**：` synthetic-stage-4.openapi.json:#/properties/audit_id `
- **影响面**：` demo/rewards.vue:L2-11 ` · rewards · display（仅接口使用位置，字段访问行仍需补齐） 前端未声明依赖该字段；不据此断言已有代码受影响。
- **建议改法（后端）**：确认额外字段是否属于当前接口，保留向后兼容。
- **建议改法（前端）**：不使用的额外字段可忽略，不将其自动加入前端需求。

## 需人工复核

### D-007 语义约定缺口 ` note `

- **差异事实**：` POST /rewards ` · response ` nullable `：前端 ` true `，后端 ` false `。
- **依据**：` demo/rewards.vue:L10 `；` synthetic-stage-4.openapi.json:#/properties/note `
- **影响面**：` demo/rewards.vue:L10 ` · rewards · display 响应取值或渲染的 nullable 约定不足或不同，边界行为待确认。
- **建议改法（后端）**：补齐 note 的 nullable 约定及边界示例，明确空值、分页总数、状态或错误处理中的对应行为。
- **建议改法（前端）**：在影响位置按确认后的 nullable 约定调整 note 的边界处理，并同步契约及测试。
- **人工复核**：候选 P1，不计入确定阻塞项；` SEMANTICS_REQUIRE_REVIEW `。

### D-009 命名需确认 ` userId `

- **差异事实**：` POST /rewards ` · response ` fieldPath `：前端 ` "userId" `，后端 ` "user_id" `。
- **依据**：` demo/rewards.vue:L11 `；` synthetic-stage-4.openapi.json:#/properties/user_id `
- **影响面**：` demo/rewards.vue:L11 ` · rewards · display 响应取值或渲染的字段名称或访问路径不同，业务含义仍需确认。
- **建议改法（后端）**：确认 userId 与 user\_id 的业务含义，再登记映射；不要仅凭相似度改名。
- **建议改法（前端）**：业务含义确认后，在影响位置调整 userId 的请求键或响应访问路径，并登记该接口和方向的映射。
- **人工复核**：候选 P1，不计入确定阻塞项；` MAPPING_REQUIRES_CONFIRMATION `。

## 匹配与来源边界

- EMBEDDINGS\_NOT\_PROVIDED: 只执行确定性匹配；语义相似度未运行，不用词形相似度冒充 embedding。

## 已确认的兼容转换

无已登记转换。

