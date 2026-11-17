# synthetic-stage-4 接口差异报告

> 对比基准：前端 v0.1 sha256:9f44e9562fcb298da41a30cd71d9bbca430a7d14e7aa1444b486f0768eea4fd6 vs 后端 v0.1 sha256:bdc6f0cd686aa406d33c2664d457d70db68902eefb476a6193595a6b687742ce
> 来源时间：前端 2026-11-04T09:00:00+08:00；后端 2026-11-04T09:00:00+08:00
> 映射版本：sha256:711cba5ef863e5ffa7c5c0a8a338ae1c914355196f5d158ba5b081dabb56f123
> 结论：确定 P0 0 / P1 0 / P2 0；待复核 1（候选 P0 1）。需人工复核，不能据此认定可联调。

| 差异类型 | 数量（含候选） |
|---|---|
| MISSING_IN_BACKEND | 0 |
| TYPE_MISMATCH | 1 |
| NESTING_MISMATCH | 0 |
| REQUIRED_MISMATCH | 0 |
| ENUM_MISMATCH | 0 |
| SEMANTIC_GAP | 0 |
| NAMING_MISMATCH | 0 |
| EXTRA_IN_BACKEND | 0 |

## P0 · 确定阻塞项

无已检测的确定项。

## P1 · 确定差异项

无已检测的确定项。

## P2 · 信息项

无已检测的确定项。

## 需人工复核

### D-001 类型不一致 ` points `

- **差异事实**：` POST /rewards ` · response ` type `：前端 ` "int" `，后端 ` "string" `。
- **依据**：` demo/rewards.vue:L7 `；` synthetic-stage-4.openapi.json:#/properties/points `
- **影响面**：` demo/rewards.vue:L7 ` · rewards · display 响应取值或渲染预期的类型与后端声明不同，需检查转换、格式及精度。
- **建议改法（后端）**：将 points 的声明及实际取值对齐为前端 int；若保留后端类型，明确范围、精度和兼容转换约定。
- **建议改法（前端）**：调整实际调用或渲染代码的类型处理；仅在兼容转换已实现且人工确认后登记转换。
- **人工复核**：候选 P0，不计入确定阻塞项；` LOW_CONFIDENCE_FIELD `。

## 匹配与来源边界

- EMBEDDINGS\_NOT\_PROVIDED: 只执行确定性匹配；语义相似度未运行，不用词形相似度冒充 embedding。

## 已确认的兼容转换

无已登记转换。

