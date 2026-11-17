# synthetic-stage-4 接口差异报告

> 对比基准：前端 v0.1 sha256:fd741adc2a12b9b55289203b3112752b1328cdd99e787a424fd7e5b24f5b956f vs 后端 v0.1 sha256:548d7f3df02c365d0642421e44af376fb8f1f50ce95f8c6e8b177f17820a6e49
> 来源时间：前端 2026-11-04T09:00:00+08:00；后端 2026-11-04T09:00:00+08:00
> 映射版本：sha256:711cba5ef863e5ffa7c5c0a8a338ae1c914355196f5d158ba5b081dabb56f123
> 结论：确定 P0 1 / P1 0 / P2 1；待复核 1（候选 P0 0）。需先修确定 P0。

| 差异类型 | 数量（含候选） |
|---|---|
| MISSING_IN_BACKEND | 1 |
| TYPE_MISMATCH | 0 |
| NESTING_MISMATCH | 0 |
| REQUIRED_MISMATCH | 0 |
| ENUM_MISMATCH | 0 |
| SEMANTIC_GAP | 0 |
| NAMING_MISMATCH | 1 |
| EXTRA_IN_BACKEND | 1 |

## P0 · 确定阻塞项

### D-001 后端缺失 ` prize_name `

- **差异事实**：` POST /rewards ` · response ` fieldPath `：前端 ` "prize_name" `，后端 ` null `。
- **依据**：` demo/rewards.vue:L6 `
- **影响面**：` demo/rewards.vue:L6 ` · rewards · display 响应取值或渲染依赖的字段缺少后端定义，无法按前端契约对齐。
- **建议改法（后端）**：补充或明确 prize\_name: string，提供对应文档证据。
- **建议改法（前端）**：在影响位置确认 prize\_name 是否仍属必要输入/展示；若采用替代字段或服务端派生值，调整请求、绑定和校验后更新契约。

## P1 · 确定差异项

无已检测的确定项。

## P2 · 信息项

### D-003 后端额外字段 ` reward_label `

- **差异事实**：` POST /rewards ` · response ` fieldPath `：前端 ` null `，后端 ` "reward_label" `。
- **依据**：` synthetic-stage-4.openapi.json:#/properties/reward_label `
- **影响面**：` demo/rewards.vue:L2-11 ` · rewards · display（仅接口使用位置，字段访问行仍需补齐） 前端未声明依赖该字段；不据此断言已有代码受影响。
- **建议改法（后端）**：确认额外字段是否属于当前接口，保留向后兼容。
- **建议改法（前端）**：不使用的额外字段可忽略，不将其自动加入前端需求。

## 需人工复核

### D-002 命名需确认 ` prize_name `

- **差异事实**：` POST /rewards ` · response ` embeddingCandidate `：前端 ` "prize_name" `，后端 ` "reward_label" `。
- **依据**：` demo/rewards.vue:L6 `；` synthetic-stage-4.openapi.json:#/properties/reward_label `
- **影响面**：` demo/rewards.vue:L6 ` · rewards · display 响应取值或渲染的字段名称或访问路径不同，业务含义仍需确认。
- **建议改法（后端）**：确认 prize\_name 与 reward\_label 的业务含义，再登记映射；不要仅凭相似度改名。
- **建议改法（前端）**：业务含义确认后，在影响位置调整 prize\_name 的请求键或响应访问路径，并登记该接口和方向的映射。
- **人工复核**：候选 P1，不计入确定阻塞项；` EMBEDDING_IS_NOT_PROOF `，` MAPPING_REQUIRES_CONFIRMATION `。
- **匹配状态**：embedding 相似度仅为建议，缺失项与额外项仍保留；需明确确认后才能落库。

## 匹配与来源边界


## 已确认的兼容转换

无已登记转换。

