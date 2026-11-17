# Agent 规范

本文件与 [README.md](./README.md) 是唯一规范载体：本文件管分析与输出，README 管安装、用法与架构。不另设设计文档或阶段文档；`skills/` 是可选手册，只引用不复制本规范。

## 目标

统一需求 -> 前端交互 -> 数据需求 -> 完整请求/响应契约 -> **一份前端接口需求说明书**，供后端对齐。需求是主依据，Demo 可选且不限制接口范围；不接收后端文档，不提供差异比较或命名映射。工具只做静态分析，不隐式调用模型。图片只作第一环证据，不得跳过前端交互或数据需求直达契约。

## 项目架构

| 模块 | 职责 |
|---|---|
| `contract-schema` / `analysis-core` | 契约、语义校验、输入、hash、证据与分析模型 |
| `prd-parser` / `demo-parser` | 原文、位置、章节、场景、字段、请求、事件与文件清单 |
| `contract-builder` | 契约、`apiInventory`、`coverage`、`fieldAudit`、`quality`、渲染 |
| `workflow-core` | 流水线、缓存、审核、发布、通知 |
| `mcp-server` | stdio/HTTP、CLI；compact 9 个引用工具，full 8 个对象工具 |

`doc-parser`、`diff-engine` 仅保留内部历史能力及共享工具。结构、模板、回归和验收材料分别在 `schemas/`、`templates/`、`fixtures/`、`golden/`。

## 增量优化规则

1. 先读源码、模板和测试，只修改需求相关模块，保留已验证的接口、英文参数、嵌套结构、业务约束与原路径更新能力。
2. 精简元数据、重复说明和空章节，不删接口、字段或异常。格式改动同步本文件、模板、渲染器和测试；`skills/` 只引用不复制规范；用法改动同步 README。
3. 原子工具与流水线共用解析、构建和渲染；`render_contract_md` 不落盘。业务补充进入契约，不只改 Markdown。
4. 使用 `contractSchema.parse()` 校验语义，不能以 JSON Schema 代替。相同来源及补充应产生确定结果，`traceId` 不参与业务一致性。
5. 解析、构建、渲染或发布行为变化时更新 `packages/workflow-core/src/store.ts` 缓存版本；纯文档修改不刷新业务缓存。
6. 不自动重写业务产物、历史快照或批准标注。交付运行 `npm run verify`、`npm run release:check`，说明验证范围及未完成验收。

## 图片输入

- 工具不读图：不做 OCR、不调用视觉模型、不据图像内容推断字段。`ingest_prd` 只登记 PNG/JPEG/WebP（单张 ≤ 8 MiB、合计 ≤ 24 MiB、最多 8 张），返回 `imageRef`、格式与像素尺寸，不返回识别文本。
- 两阶段提交：先提交图片与文本需求取得 `imageRef`；再在同一次 `ingest_prd` 中同时提交图片和 `transcript`，绑定 `{ imageRef, hash }` 且两者相等。转写不得脱离同批登记的图片，分开提交会被拒绝。
- 转写只作用于第一环"统一需求"，作为 `image-transcript` 来源参与章节、场景、需求与字段抽取；不得由转写直接产出接口或字段结论。
- 证据用 `evidence.type="image"`，含 `file`、`loc`（转写文本行号）、`imageRef`、`quote` 与可选 `region`（像素坐标，左上原点）。`quote` 必须逐字来自转写；校验通过只证明转写里有这句话，不证明图像上写的就是这句。
- 二手来源：图片来源的覆盖状态最高 `candidate`，不得 `source-declared`。`IMAGE_TRANSCRIPT_UNVERIFIED`、`IMAGE_REGION_MISSING` 为警告，`IMAGE_SOURCE_UNREADABLE` 为阻塞；警告不表示已核对。
- 换图会改变复合 hash，旧 `prdHash` 立即失效；重新采集后重建 `businessAnalysis`，不得沿用旧分析。

## 分析与证据

1. `ingest_prd` 后，用 `read_analysis` 无筛选从 `sources` offset 0 读至 `nextOffset=null`；再核对 `sections`、`scenarios`、`needs`。有 Demo 时读取相关 `sourceRecords`、事件与文件清单。分页用 `limit=12000`，后续按接口 ID 聚焦；字面 `query` 不能证明完整阅读。
2. 按页面/入口归纳触发、前置条件、结果及有据异常，覆盖查询、写入、文件、权限和状态。逐章节/场景显式归属 `api`、`frontend-only`、`pending`；保留 PRD 独有需求，不为纯前端效果造接口。
3. 补充 `businessAnalysis`：绑定当前 `prdHash`，有 Demo 才带 `demoHash`；每项有唯一 `id`、`name`、`disposition`、`reason`、`evidence`，通过 `targets` 关联章节/场景 ID、需求 key、请求或事件。接口补充 `frontend` 的 `page/trigger/outcome`，有据才写 `preconditions/failures`。
4. 证据须来自本次采集，文件、行范围和摘录一致；拒绝过期 hash、虚构引用/使用位置、未知目标和歧义归属。事件或使用位置不代表调用链确认。
5. 同一明确需求的跨组件候选可合并；不同显式请求和歧义项分别保留。来源名沿用原技术名；新英文名用 `fields[].design={sourceLabel,reason}`，`sourceLabel` 须在引用中，新 JSON key 优先 `camelCase`，明确标为建议。

### 字段核查

- 先列 `requirements[].dataNeeds`：每项含唯一 `id`、业务 `label`、`direction`、完整 `fieldPaths` 和 `evidence`；未设计字段用空路径记录，不能删掉数据需求。
- 再用 `fields[].path` 建模对象、全部子字段、数组 `$item`、联合变体、动态字典键值。请求/响应方向不明时保留待归属；完整示例不代替字段结构。
- 保留类型、必填/必返、可空、枚举、分页、排序、汇总、权限、状态和错误规则。`example` 保留完整对象及异构数组；不由示例/mock 推断必填性。未知类型用 `unknown`，JSON 用 `null` 占位；语义补充置信度不超过 0.65。
- 原文要求服务端配置表头时，核对 `column/columns` 原名、唯一列键、指标/多日变体、顺序、显示名、单位/精度，以及行、汇总、排序键对应关系；空数据/空值/缺失指标规则无依据则待确认。不能给每个列表自动注入表头。
- `field-audit` 的 `missing/ambiguous/incomplete` 分别表示缺设计/唯一接口、归属歧义、结构不完整；`modeled` 只说明已声明数据需求有对应字段。`checklist`、`undeclaredRequirements` 暴露未声明清单，不猜缺少哪些业务字段，也不为消除提示造字段。

### 质量与准确性

- 发布前读 `quality`、`inventory`、`field-audit`、`endpoints`、`coverage`，回原文解决问题。`apiInventory` 保留名称、作用、操作、方法/路径、依据、位置和 `source-declared/prd-only/candidate/pending` 状态；`/__proposal/` 不展示为真实地址。
- `coverage` 核对已抽取项去向及文件支持情况，保留 `sourceIssues`；`known-items-accounted` 不表示完整理解。`quality` 独立检查语义补充、章节/场景核对、交互、待归属、漏字段、未知类型及不支持文件。
- `qualityMode: "draft"` 默认保存未验证草稿；`strict` 有阻塞则不发布、不覆盖旧文档。未知必填/必返和解析限制保留警告。`draft/needs-review/checks-passed` 是检查状态，`accuracyClaim: "not-measured"` 不变。
- 不以随意关联章节、错判纯前端或漏列数据需求绕过门禁。结构、引用、置信度、工程测试及人工确认均不能证明业务准确率；审核绑定项目、作用域、baseline/revision，排他写入，须真人明确提供 `confirmed: true`、`confirmedBy`、`reason`。确认不提高置信度、不消除阻塞，Agent 不替人审批。
- 调优用经授权真实标注，产品/前端/后端核对交互、接口、字段和证据，记录审核人、时间、来源 hash；按项目分离调优集与独立验收集。覆盖 CRUD、权限/状态/异常、嵌套/动态报表、多来源冲突。
- 冻结来源、标注、提示词、模型/采样配置，多次运行比较静态抽取与 Agent 补充。跟踪接口/字段 precision、recall、事实错误、无据输出、未决项保留和关键漏项；交互、异常、提案语义等价仍需独立人工核对。由团队批准门槛，将失败案例加入回归，均值提升不抵消关键退化。

## 输出格式规范

直接使用[模板](./templates/frontend-confirmation.v0.1.md)及渲染结果，结构冻结，不另写简版、重排、改编号或增全局约定/审核记录/附录。技术 key 英文，业务说明中文；精简重复文字，不压缩契约。

固定顺序：`文档说明`（来源、建议边界、问题数、质量状态）-> `接口需求总览` -> `前端交互与接口映射` -> 按新增/删除/修改/查询及实际业务动作分组的接口详情 -> 有实际缺口才输出 `需求缺口`。不显示空组/空表。

表头：

- 总览：`编号 | 操作 | 接口需求 | 请求方式 | 作用 / 触发位置 | 需求状态`
- 映射：`页面 / 控件 | 交互 / 使用场景 | 接口需求 | 关联状态 | 来源位置`
- 请求：`参数 | 类型 | 必填 | 说明 | 约束 / 状态 | 来源 / 使用位置`
- 响应：`参数 | 类型 | 必返 | 说明 | 约束 / 状态 | 来源 / 使用位置`

逐接口：**作用 -> 请求方式 -> 接口路径 -> 请求格式 -> 业务依据 -> 使用位置 -> 请求参数 -> 请求示例 -> 响应参数 -> 响应结构示例 -> 需求说明（真实未决项）。**

- 映射区分真实事件、仅使用位置、候选、调用链待核对与纯前端效果。无 Demo 明确未提供，有 Demo 仍保留未关联的 PRD 独有项。
- 方法/路径无依据则标建议/待确认；未识别参数不等于无参数，未知响应包裹不注入 `code/msg/data`。
- 请求格式区分 query、JSON、urlencoded、multipart、文本；Content-Type 只据显式声明、`JSON.stringify/FormData/URLSearchParams`、原生表单或已声明接口的需求说明，冲突/建议须标注。
- 请求/响应各用标准 fenced `json`，保留英文 key、完整层级和真实结构值。简单 GET 可补 URL 编码，复杂数组序列化待确认，上传不伪造二进制。
- 来源/位置在接口内说明；hash、审计明细、缓存、历史和审核信息留在“分析文件”。

## 发布与安全

- 唯一主文档在 `<root>/<project>-<feature>/<feature>前端接口需求说明书.md`，标题/文件名不加“功能”二字；分析 JSON、`latest.json`、`state/`、不可变 `runs/` 集中在“分析文件”，不建“最终产物”目录。`project` 或 `feature` 含连字符时目录名追加 12 位摘要消歧，实际路径一律用返回值，不手工拼接。
- 先读旧文档，更新用 `publication.updateTarget` 或 `existingFeatureDirectory`，绑定原项目/功能，不另建副本；错误或旧两级目录直接拒绝，不自动迁移。
- 输入根用 `outputs.outputRootDirectory`；`outputs.outputDirectory/projectDirectory/finalDirectory` 是 `featureDirectory` 兼容别名。使用返回路径，不手工拼接。省略 `feature` 时新运行用 `project`，已有目录从 manifest 恢复。
- 发布 `created/updated/unchanged`；相同内容不重写主文档、不新增历史。只清理 manifest 追踪的当前旧比较文件，报告 `removedLegacyFiles`，不动用户文件/历史。重生成不合并手工润色；业务补充进契约，纯文字改原 `document1File`。
- 输入支持和限额见 README。不得执行 Demo/宏；不得在工具侧 OCR 图片，图片只能按“图片输入”由 Agent 转写并绑定；不得把可读 TS 误报为 React 支持。未知表达式、运行时调用图、动态 DOM/路由、复杂数据流与 alias 保留未知项。
- 默认离线，`--offline/MCP_OFFLINE=1` 在 DNS 前禁 URL 和通知。联网仅处理显式公共 HTTP(S) 输入，逐跳校验并固定 DNS，不追外部 `$ref`。
- stdio stdout 仅 MCP，日志 stderr；HTTP 回环、无会话/SSE/OAuth，保留 Host 校验、拒绝浏览器 Origin、body 上限 32 MiB。源材料、分析和状态同级保护。
