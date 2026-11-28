---
name: interface-contract-analysis
description: This skill should be used when turning a PRD or unified requirement source into one frontend interface requirements document for backend alignment, driven by req2spec MCP tools. It gives only the tool order and failure handling; all analysis, evidence, field, interaction, image and quality-code rules live in the package's AGENT.md, and installation/tool usage in README.md. Trigger when the user asks to analyze requirements, build an interface contract, or publish a 前端接口需求说明书.
---

# 前端接口契约分析

把统一需求转成**一份**供后端对齐的前端接口需求说明书。工具负责确定性（解析、hash、质量门禁、落盘），本 skill 只给操作顺序与故障处理。

规范只有两份载体，都在 req2spec 包根目录（安装后为 `node_modules/req2spec/`）：**分析与输出规范看 `AGENT.md`**，**安装、输入限额、命令与工具看 `README.md`**。本 skill 被复制到 `.codebuddy/skills/` 后不再自带规范副本，按包位置读这两份；冲突以 `AGENT.md` 为准。

## 主链路不可变更

```text
统一需求 -> 前端交互 -> 数据需求 -> 完整请求/响应契约 -> 一份前端接口需求说明书
```

不新增环节、不跳过环节、不重排顺序。图片转写只增强第一环的证据，Demo 只作第一环的实现证据，二者都不得越过前端交互与数据需求直达契约。

## 适用与不适用

适用：PRD / Markdown / DOCX / XLSX / 需求截图转写 → 前端接口需求说明书；已有产物在原路径更新。

不适用：后端文档比对与字段映射（能力已移除）；把 Demo 当需求来源（Demo 只作实现证据）；替代人工审批。

## 工作流

按顺序执行，不跳步。

1. `echo` 确认连通。
2. `ingest_prd` 获取 `prdRef`、hash 与 `uiModel`。先读 `read_analysis` 的 `digest`：一次给出来源、控件组、章节、场景、需求、字段与阻塞；再按 `focus` 读 `sources`/`sections` 取逐字引文，需要全文时从 `offset=0` 读到 `nextOffset=null`，**不带 `query`**；`query` 只用于定位，不构成阅读。
3. 输入含图片时按两阶段提交：先 `ingest_prd` 提交图片与文本需求取得 `imageRef`（工具只返回格式与像素尺寸），读图转写后在同一次 `ingest_prd` 中同时提交图片与 `transcript`（`imageRef` 等于 `hash`）。分开提交会被拒绝；转写格式、必写内容与不可读处理见 `AGENT.md` 的「图片输入」。
4. 需要实现证据时再 `ingest_demo` 获取 `demoRef`；无 Demo 只记录来源限制，不推测，也不在文档中重复声明。
5. 有 `uiModel` 时先定形态：`shape=collection`（同构选择组 ≥2）是一个面板，只建模一个查询回显接口与一个整体保存接口，查询返回全部分组当前值后按返回值渲染；字段按控件组建模，未覆盖的组由构建器汇总为一条缺口。
6. **统一需求**：`digest` 已含 `sections`/`scenarios`/`needs`/`fields` 骨架；有 Demo 再读 `interactions`。逐章节、逐场景显式归属 `api` / `frontend-only` / `pending`，不允许留空；判定顺序见 `AGENT.md` 的「需求归属与前端交互」。
7. **前端交互**：为每个 `api` 需求写页面、触发、可见结果、失败面与前置条件；不得把"使用位置"当触发事件，不得为纯前端效果造接口。
8. **数据需求**：先列 `requirements[].dataNeeds`（唯一 `id`、业务 `label`、`direction`、完整 `fieldPaths`、`evidence`）。未设计字段用空路径记录，不能删掉数据需求，也不能先写字段树再倒补 `dataNeeds`。
9. **完整契约**：再按 `fields[].path` 建模对象、全部子字段、`$item`、`$variant`、必填/可返、可空、枚举、示例；类型、路径语法与表格类核对见 `AGENT.md` 的「字段核查」。
10. 绑定当前 `prdHash`（有 Demo 才带 `demoHash`）；每项 requirement 含唯一 `id`、`disposition`、`reason`、`evidence`、`targets`；接口项补 `frontend` 的 `page/trigger/outcome`，有据才写 `preconditions/failures`。
11. `build_contract`（或 `run_pipeline` 先以 `qualityMode: "draft"` 落盘）。
12. 读 `quality` → `endpoints` → `field-audit` → `coverage`，按 `AGENT.md` 的「质量码」逐条修阻塞。修完重新 `build_contract`，`traceId` 不参与一致性判断。
13. 阻塞清零后以 `qualityMode: "strict"` 发布。更新已有产物用 `publication.updateTarget` 或 `existingFeatureDirectory`，输出根取 `outputs.outputRootDirectory`。发布布局、路径别名与清理规则见 `AGENT.md` 的「发布与安全」；不手写分析文件，也不改 `runs/` 历史。

## 规范入口

下表只给位置，不重复内容；打开包内 `AGENT.md` / `README.md` 按章节名查找。

| 需要什么 | 位置 |
|---|---|
| 目标、铁律、模块职责 | `AGENT.md`「目标」「铁律」「项目架构」 |
| 输入组合、证据硬规则、二手来源等级 | `AGENT.md`「统一输入与证据等级」 |
| 图片登记、两阶段提交、转写格式 | `AGENT.md`「图片输入」 |
| 需求归属、交互四元组、状态与副作用清单 | `AGENT.md`「需求归属与前端交互」 |
| 字段类型、path 语法、四类事实、表格类核对 | `AGENT.md`「字段核查」 |
| 质量码触发条件与修复顺序 | `AGENT.md`「质量码」 |
| 文档结构、表头、逐接口顺序 | `AGENT.md`「输出格式规范」 |
| 安装、MCP 接入、输入限额、CLI、工具表、评测 | `README.md` |

## 错误处理

| errorCode | 动作 |
|---|---|
| `INPUT_NOT_FOUND` | ref 不存在或 artifact 目录已变更；重新 ingest，不复用旧 ref |
| `INVALID_INPUT` | 先看 message 定位：hash 过期→重新 ingest；引文不匹配→回原文逐字复制并按 `loc` 收窄；`file` 与采集名不一致→用采集返回的相对名；引用类型不符→检查 `type` |
| `INPUT_TOO_LARGE` | 拆分来源或先导出精简文本；不裁剪需求语义 |
| `UNSUPPORTED_INPUT` | 需先转文本或转写（见 `AGENT.md`「图片输入」）；不猜内容 |
| `INTERNAL_ERROR` | 记录 `traceId`，不改输入盲目重试 |

## 明确不做

不写简版文档、不重排章节、不追加全局约定/审核记录/附录；不合并手工润色（重生成会替换）；不编辑 `runs/` 历史；不把分析 JSON 写进主文档；不在本 skill 复制或改写规范。
