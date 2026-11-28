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
5. 有 `uiModel` 时先定形态：`shape=collection`（同构选择组 ≥2）先分两类。设置/口径/选项面板（选项由服务端下发）只建一个无请求参数的选项查询，用 `requirements[].optionQuery` 声明 `GET` 路径与分组选项，响应为 `list[]` 的 `query_name/resource_type/options/has_more`；选择值不进入该请求，`应用/确定` 后的报表重查另判，结果区未展示时不塞进该接口。有结果区的筛选面板才把选择组作为查询请求参数，响应写结果区可见字段，结果区未展示时才用 `dataNeeds[].sourceGap`。只有明确“保存/提交/持久化/再次打开仍生效”证据才加整体保存接口；`应用/确定/查询/筛选` 只是查询触发。不按控件逐个造接口。
6. **统一需求**：`digest` 已含 `sections`/`scenarios`/`needs`/`fields` 骨架；有 Demo 再读 `interactions`。逐章节、逐场景显式归属 `api` / `frontend-only` / `pending`，不允许留空；判定顺序见 `AGENT.md` 的「需求归属与前端交互」。
7. **前端交互**：为每个 `api` 需求写页面、触发、可见结果、失败面与前置条件；不得把"使用位置"当触发事件，不得为纯前端效果造接口。
8. **数据需求**：先列 `requirements[].dataNeeds`（唯一 `id`、业务 `label`、`direction`、完整 `fieldPaths`、`evidence`）。未设计字段用空路径记录，不能删掉数据需求，也不能先写字段树再倒补 `dataNeeds`。`optionQuery` 已生成响应字段时，不再重复写 `fields` 或请求 `dataNeeds`。
9. **完整契约**：再按 `fields[].path` 建模对象、全部子字段、`$item`、`$variant`、必填/可返、可空、枚举、示例；类型、路径语法与表格类核对见 `AGENT.md` 的「字段核查」。来源确实未展示的数据用空 `fieldPaths` + `sourceGap` 记录，不造字段；strict 会阻塞，draft 保留缺口。
10. 绑定当前 `prdHash`（有 Demo 才带 `demoHash`）；每项 requirement 含唯一 `id`、`disposition`、`reason`、`evidence`、`targets`；接口项补 `frontend` 的 `page/trigger/outcome`，有据才写 `preconditions/failures`。
11. `build_contract`（或 `run_pipeline` 先以 `qualityMode: "draft"` 落盘）。
12. 读 `quality` → `endpoints` → `field-audit` → `coverage`，按 `AGENT.md` 的「质量码」逐条修阻塞。修完重新 `build_contract`，`traceId` 不参与一致性判断。
13. 阻塞清零后以 `qualityMode: "strict"` 发布；存在 `SOURCE_GAP_UNRESOLVED` 时先用 `draft` 保存并列出缺口，补来源后再 strict。更新已有产物用 `publication.updateTarget` 或 `existingFeatureDirectory`，输出根取 `outputs.outputRootDirectory`。发布布局、路径别名与清理规则见 `AGENT.md` 的「发布与安全」；不手写分析文件，也不改 `runs/` 历史。

### 选项面板写法

`uiModel.shape=collection` 且选项由服务端下发时，一个面板只声明一个 `api/read` + `optionQuery`，不再写请求字段：

```json
{
  "id": "queryOptions",
  "name": "查询数据口径设置",
  "operation": "read",
  "disposition": "api",
  "reason": "弹窗渲染服务端配置的口径分组与选项；点击应用后的报表重查另属一个接口",
  "evidence": [{ "type": "prd", "file": "image-transcript.md", "loc": "L15", "quote": "赠款　◉扣除赠款后　○扣除赠款前" }],
  "targets": ["<digest 中的 ui read need key>"],
  "frontend": { "page": "数据口径设置弹窗", "trigger": "打开弹窗时", "outcome": "展示口径分组与选项" },
  "optionQuery": {
    "name": "查询数据口径设置",
    "method": "GET",
    "path": "/data-scopes",
    "resourceType": "caliber",
    "responseContainer": "list",
    "groups": [
      { "label": "赠款", "scopeCode": "gift", "options": [
        { "label": "扣除赠款后", "value": "after" },
        { "label": "扣除赠款前", "value": "before" }
      ] }
    ]
  }
}
```

`groups` 必须覆盖 uiModel 的全部选择组；`label` 必须逐字来自引文或 uiModel，`value`/`scopeCode` 是显式设计。路径用资源名（如 `/data-scopes`），不要 `/getXxx`；构建器生成 `{ code, message, data }` 统一结构，业务字段在 `data.list[]`（`query_name/resource_type/options[].value|label|meta.scope_code/has_more`），请求参数写“无”。“应用/确定”后的报表查询另建 requirement，不要复用这个请求。

## 单图快路径

只有一张截图/转写时按此顺序，不做额外探索：

1. `ingest_prd` 一次提交图片与转写（两阶段绑定），读 `read_analysis` 的 `digest`；`verbatim=true` 时直接按 `loc` 引用，不再读 `sources`。
2. 按选项面板建一个 `api/read`：`optionQuery` 声明 GET 路径、分组与选项，请求为无；不把选择值放进请求，不建写接口。若有结果区证据，再单独建模报表查询；没有就只交付选项查询。
3. `build_contract` 一次；只按 blocking 的 `subject` 定向修复，不重读整份规范。
4. `run_pipeline` 一次：无阻塞用 `strict`，有真实来源缺口用 `draft` 并列出缺口。

预期 4-5 次 MCP 调用；同一输入超过 2 次 `build_contract` 或 5 分钟先停下报告原因，不用 `run_pipeline` 当探针反复重跑。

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
