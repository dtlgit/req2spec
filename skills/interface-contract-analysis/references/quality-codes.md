# 质量码修复指引

> 规范真源是 `AGENT.md` 的“质量与准确性”和 `packages/contract-builder/src/quality.ts`。本文件只给修复顺序与禁止动作；`npm run skill:check` 校验现行码是否同步。

`quality.issues[].code` 是修复入口。改完必须重新 `build_contract`，不要手工改分析 JSON。

`status` 判定：无 `businessAnalysis` → `draft`；存在 blocking → `needs-review`；无 blocking → `checks-passed`。`checks-passed` 不代表业务准确率。

## 现行（contract 0.1）

### SEMANTIC_ANALYSIS_MISSING

触发：没有可用的 `businessAnalysis.requirements`。

修复：按 `frontend-interaction.md` 逐章节产出 requirements，绑定当前 `prdHash`。不要用零散字段或 Demo 请求凑数。

### SOURCE_NOT_REVIEWED

触发：某需求章节没有被任何 requirement 显式覆盖。`targets` 命中章节 ID，或 evidence 引文完整覆盖该章节，才算已核对。

修复：为该章节补 requirement 并写入 `targets`。半覆盖（引文只覆盖章节一部分）不算核对，属常见失败原因。

### SCENARIO_NOT_REVIEWED

触发：`frontendScenarios` 或 `needs` 推导出的场景未被核对。

修复：逐场景给 `disposition` 与理由。不要把多个场景合并成一条 requirement。

### INTERACTION_NOT_MODELED

触发：某接口的关联 requirement 中没有 `frontend` 块。

修复：补 `page/trigger/outcome`，有据再补 `preconditions/failures`。静态请求或"使用位置"不能代替交互分析。

### API_NOT_MODELED

触发：`coverage` 中仍有 `pending` 项，或契约里完全没有接口。

修复：把 pending 逐条判为 api / frontend-only 并写理由。全部是纯前端需求时，也不得发布空文档——需明确说明并保留 `需求缺口`。

### FIELD_NOT_MODELED

触发：字段 `type` 为 `unknown`，或 `field-audit` 出现 `missing/ambiguous/incomplete`。

修复：回原文补类型与结构。确实无法确定时保留 `unknown` 并在 `需求说明` 写明缺什么依据；不要靠删字段或造字段消除提示。

### FIELD_FACT_UNCONFIRMED

触发：`required === null`（必填/必返未确认）。级别 warning。

修复：查显式校验规则或需求声明。仍无据则保持未确认并记录，不能用示例"确认"。

### SOURCE_LIMITATION

触发：来源存在解析限制，或 Demo 中有 `unsupported` 文件。

修复：warning 项在文档中保留说明；`unsupported` 文件的 blocking 项需在 `需求缺口` 逐文件列出，不猜其内容。

### IMAGE_TRANSCRIPT_UNVERIFIED

触发：存在 `evidence.type="image"` 且图片已有转写。级别 warning。

处理：这是不可消除的警告——转写是否忠实于图像只能人审。不要通过改写 quote、删证据或改坐标来"消除"；在 `需求说明` 保留未决项，等待人工确认。

### IMAGE_REGION_MISSING

触发：图片证据缺 `region`，或区域越界。级别 warning。

修复：补像素坐标（左上原点），确保 `x + w`、`y + h` 不超过登记尺寸；无法定位时移除该证据，不猜区域。

### IMAGE_SOURCE_UNREADABLE

触发：图片未登记、短边小于 320px，或源文件已不可用。级别 blocking。

修复：重新登记可读的图片，或在文本需求中补充该信息。不要用同名占位图或凭记忆重写转写。

## 预登记（contract 0.2，未实现）

以下规则码尚未进入 `quality.ts`，只有名称登记。实现前不得引用为现行门禁，也不得在产物中输出。

### UI_INTERACTION_MISSING
### UI_OUTCOME_MISSING
### UI_QUERY_STATE_MISSING
### UI_PAGINATION_MISSING
### UI_MUTATION_EFFECT_MISSING
### UI_DELETE_CONFIRM_MISSING
### UI_EFFECT_ENDPOINT_MISSING
### UI_DOUBLE_SUBMIT_MISSING
### UI_FILTER_RESET_MISSING
### UI_UPLOAD_PROGRESS_MISSING
### UI_EXPORT_ASYNC_UNDECLARED
### UI_PERMISSION_UNSTRUCTURED
### FRONTEND_LEGACY_REDUNDANT

对应判定与级别见 v0.2 文档；本节只登记名称，避免提前编造实现细节。

## 修复顺序

1. 先修 `SEMANTIC_ANALYSIS_MISSING`（其余项依赖它才能计算）。
2. 再修 `SOURCE_NOT_REVIEWED` / `SCENARIO_NOT_REVIEWED`（覆盖类）。
3. 再修 `API_NOT_MODELED`（归属类）。
4. 再修 `INTERACTION_NOT_MODELED`（交互类）。
5. 最后修 `FIELD_NOT_MODELED` / `FIELD_FACT_UNCONFIRMED`（字段类）。
6. `SOURCE_LIMITATION` 无法消除时如实记录，不用改结论绕过。

任何一步都不允许通过：删需求、删接口、把 blocking 改成 warning、伪造 evidence 来"通过"。
