---
name: interface-contract-analysis
description: This skill should be used when turning a PRD or unified requirement source into one frontend interface requirements document for backend alignment, driven by req2spec MCP tools. It covers reading all sources completely, classifying every section and scenario as API, frontend-only or pending, modeling nested request/response fields with evidence, and clearing quality blockers before strict publication. Trigger when the user asks to analyze requirements, build an interface contract, or publish a 前端接口需求说明书.
---

# 前端接口契约分析

把统一需求转成**一份**供后端对齐的前端接口需求说明书。工具负责确定性（解析、hash、质量门禁、落盘），本 skill 负责语义判断（如何归属、如何建模、如何修阻塞）。

## 主链路不可变更

```text
统一需求 -> 前端交互 -> 数据需求 -> 完整请求/响应契约 -> 一份前端接口需求说明书
```

只提供每一环的方法与反例，不新增环节、不跳过环节、不重排顺序。图片转写只增强第一环的证据，Demo 只作第一环的实现证据，二者都不得越过前端交互与数据需求直达契约。

## 适用与不适用

适用：PRD / Markdown / DOCX / XLSX / 需求截图转写 → 前端接口需求说明书；已有产物在原路径更新。

不适用：后端文档比对与字段映射（能力已移除）；把 Demo 当需求来源（Demo 只作实现证据）；替代人工审批。

## 铁律

1. **需求是唯一主依据**。Demo 可选，且不得缩小接口范围；Demo 里没有的 PRD 需求照样保留。
2. **每个断言可回溯到原文**。quote 逐字来自本次采集文本，loc 使用采集返回的位置；不拼接、不改写、不用标题充当引文。
3. **不编造**。方法、路径、字段、事件、调用链、响应包裹（`code/msg/data`）无依据一律标建议或待确认。
4. **示例不自证必填**。mock 和示例只说明结构，不能推断 `required`/`nullable`。
5. **二手来源不得升级为一手证据**。图片转写、Demo 静态推断最多为 `candidate`，不能标 `source-declared`。
6. **`checks-passed` 只表示可机检项通过**，不是业务准确率，也不是人工批准。不替人填写审核结论。

## 工作流

按顺序执行，不跳步。

1. `echo` 确认连通。
2. `ingest_prd` 获取 `prdRef` 与 hash。compact 模式必须先用 `read_analysis` 的 `sources` 视图从 `offset=0` 读到 `nextOffset=null`，**不带 `query` 过滤**；`query` 只用于定位，不构成阅读。
2b. 输入含图片时按两阶段提交：先 `ingest_prd` 提交图片与文本需求，取得 `imageRef`（工具只返回格式与像素尺寸，不含识别文本）；再读 `references/image-transcript.md`，按其中区域划分与逐字格式读图转写，并在**同一次** `ingest_prd` 中同时提交图片和 `transcript`（`imageRef` 与 `hash` 相等）。分开提交会被拒绝；禁止跳过转写直接据图推断字段、方法、路径。
3. 需要实现证据时再 `ingest_demo` 获取 `demoRef`；无 Demo 明确记录"未提供"，不推测。
4. **统一需求**：依次读 `sections` → `scenarios` → `needs` → `fields`；有 Demo 再读 `interactions`。逐章节、逐场景显式归属 `api` / `frontend-only` / `pending`，不允许留空。
5. **前端交互**：为每个 `api` 需求写页面、触发、前置条件、可见结果与失败面，见 `references/frontend-interaction.md`。不得把"使用位置"当触发事件，不得为纯前端效果造接口。
6. **数据需求**：先列 `requirements[].dataNeeds`（唯一 `id`、业务 `label`、`direction`、完整 `fieldPaths`、`evidence`）。未设计字段用空路径记录，不能删掉数据需求，也不能先写字段树再倒补 `dataNeeds`。
7. **完整契约**：再按 `fields[].path` 建模对象、全部子字段、`$item`、`$variant`、必填/可返、可空、枚举、示例，见 `references/field-modeling.md`。
8. 绑定当前 `prdHash`（有 Demo 才带 `demoHash`）；每项 requirement 含唯一 `id`、`disposition`、`reason`、`evidence`、`targets`；接口项补 `frontend` 的 `page/trigger/outcome`，有据才写 `preconditions/failures`。
9. `build_contract`（或 `run_pipeline` 先以 `qualityMode: "draft"` 落盘）。
10. 读 `quality` → `endpoints` → `field-audit` → `coverage`，按 `references/quality-codes.md` 逐条修阻塞。修完重新 `build_contract`，`traceId` 不参与一致性判断。
11. 阻塞清零后以 `qualityMode: "strict"` 发布。更新已有产物用 `publication.updateTarget` 或 `existingFeatureDirectory`，输出根取 `outputs.outputRootDirectory`。

## 参考文件加载表

| 何时加载 | 文件 |
|---|---|
| 写任何 `evidence`、绑定 hash、处理引用报错 | [evidence-and-hashes.md](references/evidence-and-hashes.md) |
| 列 `dataNeeds`、拆字段、处理嵌套数组/联合类型/表头/分页 | [field-modeling.md](references/field-modeling.md) |
| 判定需求归属、写页面/触发/结果/失败、判断纯前端效果 | [frontend-interaction.md](references/frontend-interaction.md) |
| `quality` 有阻塞、需按规则码修复 | [quality-codes.md](references/quality-codes.md) |
| 写正文、核对标题顺序与表头 | [AGENT.md](../../AGENT.md) 的"输出格式规范"（唯一真源，skill 不复制） |
| 输入含原型图、状态图、表头截图 | [image-transcript.md](references/image-transcript.md) |

只加载当前步骤需要的文件，不预读全部。

## 错误处理

| errorCode | 动作 |
|---|---|
| `INPUT_NOT_FOUND` | ref 不存在或 artifact 目录已变更；重新 ingest，不复用旧 ref |
| `INVALID_INPUT` | 先看 message 定位：hash 过期→重新 ingest；引文不匹配→回原文逐字复制；引用类型不符→检查 `type` |
| `INPUT_TOO_LARGE` | 拆分来源或先导出精简文本；不裁剪需求语义 |
| `UNSUPPORTED_INPUT` | 该格式需先转文本或转写（见 `references/image-transcript.md`）；不猜内容 |
| `INTERNAL_ERROR` | 记录 `traceId`，不改输入盲目重试 |

## 明确不做

不写简版文档、不重排章节、不追加全局约定/审核记录/附录；不合并手工润色（重生成会替换）；不编辑 `runs/` 历史；不把分析 JSON 写进主文档。
