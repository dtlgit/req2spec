# Agent 规范

本文件与 [README.md](./README.md) 是唯一规范载体：本文件管分析与输出，README 管安装/用法/架构；不另设设计文档，`skills/` 只引用不复制。

## 目标

统一需求 -> 前端交互 -> 数据需求 -> 完整请求/响应契约 -> **一份前端接口需求说明书**，供后端对齐。需求是唯一主依据；Demo 只作实现证据、不限制接口范围，不接收后端文档、不做差异比较。工具只做静态分析，不隐式调用模型；不得跳过前端交互或数据需求直达契约。

## 铁律

三条准则即三条铁律，冲突时按 **准确 > 质量 > 效率** 取舍。

1. **准确**：需求是唯一主依据，Demo 可选且不缩小接口范围；每句断言可回溯，`quote` 逐字、`loc` 用采集位置、不以标题充当引文；方法、路径、字段、事件、调用链、响应包裹无依据只标建议或待确认；示例与 mock 不证明必填，二手来源最高 `candidate`。
2. **质量**：`checks-passed` 只表示可机检项通过，不是准确率也不是批准；阻塞未清零不发布，不替人审批，不为过门禁删需求、删接口、造证据或把 blocking 改 warning。
3. **效率**：记录粒度不随输入粒度放大。同一事实只记一次，已归属即关闭，可推导的不另存；不重复免责声明与同构字段表；复杂度预算见 `tests/complexity-budget.test.ts`。准则不得跳过前端交互、数据需求或证据核查。

## 项目架构

| 模块 | 职责 |
|---|---|
| `contract-schema` / `analysis-core` | 契约、语义校验、输入、hash 与证据 |
| `prd-parser` / `demo-parser` | 章节、场景、字段、请求、事件与清单 |
| `contract-builder` | 契约、`apiInventory`、`coverage`、`fieldAudit`、`quality`、渲染 |
| `workflow-core` | 流水线、缓存、审核、发布、通知 |
| `mcp-server` | stdio/HTTP、CLI；compact 9 个引用工具，full 8 个对象工具 |

`doc-parser`、`diff-engine` 只保留内部能力与共享工具；结构、模板、回归材料分置于 `schemas/`、`templates/`、`fixtures/`、`golden/`。

## 增量优化规则

1. 先读源码、模板和测试，只改相关模块，保留已验证接口、英文参数、嵌套结构与业务约束。
2. 精简重复说明与空章节，不删接口、字段或异常；格式改动同步本文件、模板、渲染器与测试，用法改动同步 README。
3. 原子工具与流水线共用解析、构建、渲染；`render_contract_md` 不落盘；业务补充进契约，不只改 Markdown。
4. 用 `contractSchema.parse()` 校验语义，不以 JSON Schema 代替；相同来源须产生确定结果，`traceId` 不参与一致性。
5. 解析、构建或渲染行为变化时 bump 对应版本常量（`REQUIREMENT/IMAGE/DEMO_PARSER_VERSION`、`CONTRACT_BUILDER_VERSION`）；缓存键由其派生，纯文档改动不动版本。
6. 不自动重写产物、快照或批准标注；交付运行 `npm run verify`、`release:check` 并说明范围。

## 统一输入与证据等级

- 输入不限组合：文本、Markdown、DOCX/XLSX、转写、Demo 可单独或混用。缺少 Demo、字段表或路径只记来源限制，在文档说明声明一次。
- 工具不读图：不做 OCR、不调用视觉模型。`ingest_prd` 只登记 PNG/JPEG/WebP（单张 ≤ 8 MiB、合计 ≤ 24 MiB、最多 8 张），返回 `imageRef` 与像素尺寸。
- 两阶段提交：先提交图片与文本取得 `imageRef`；再在同一次 `ingest_prd` 提交图片和 `transcript`，绑定 `{ imageRef, hash }` 且相等；分开提交被拒绝。
- 转写属二手来源，只作用于第一环。`evidence.type="image"` 含 `file`、`loc`（转写行号）、`imageRef`、`quote` 与可选 `region`，`quote` 须逐字来自转写；覆盖最高 `candidate`，`IMAGE_TRANSCRIPT_UNVERIFIED`/`IMAGE_REGION_MISSING` 为警告、`IMAGE_SOURCE_UNREADABLE` 为阻塞；换图即换复合 hash，旧 `prdHash` 失效须重建分析。

### 证据硬规则

1. `loc` 是归一化文本行号，不是原文件行号；DOCX/XLSX 引用前先核对 `sourceDocuments[].locations` 的映射。
2. `quote` 逐字复制，保留标点与换行结构；不合并两段、不省略中间内容、不把多行压成一行。
3. `file` 用采集返回的相对名，不带盘符、不带 `..`；省略时按本次来源匹配，多来源必须写明。
4. 一条 evidence 只证一件事；跨章节结论拆成多条，引文行数远小于 `loc` 跨度时计入 `EVIDENCE_RANGE_LOOSE`。
5. `prdHash` 必须等于本次 `ingest_prd` 的 hash，提供 Demo 时同时给 `demoHash`；来源变更后重新 ingest，不改旧 hash 蒙混。

| 来源 | 最高覆盖状态 | 说明 |
|---|---|---|
| PRD 正文明确声明 | `source-declared` | 一手 |
| Demo 显式请求 | `candidate` | 实现证据，不升级 |
| 图片转写 | `candidate` | 转写不可自动核验 |
| 静态推断字段（非源码观测） | `candidate` | 需人审 |

## 图片输入

登记与两阶段提交流程见上节；工具只校验 hash、引文自洽与区域范围，识别由具备多模态能力的 Agent 完成。以下是转写本身的规范：

- 转写作为独立来源（`format="image-transcript"`），与文本同构抽取章节、场景、需求与字段；证据 `type="image"` 含 `file`、`loc`（转写行号）、`imageRef`、`quote` 与可选 `region={x,y,w,h}`。
- 转写格式：每个语义单元一段，`[IMAGE <imageRef> 区域 x,y,w,h]` + `原文：`逐字 + `不确定：`（难辨标 `[?]`）；同组控件合并，`region` 取并集；不合并无关区域、不猜字；口语化标注保留原话，判定留给 `businessAnalysis`。
- 必写内容：原型/截图写页面、区域、控件文案与可见状态；状态图写状态与迁移条件；表头图写逐列显示名、顺序、单位、精度与是否汇总，不猜唯一键；时序图写参与者与步骤顺序，不把箭头当调用链。
- 转写缺页面/区域标注时，`uiModel` 记“来源未标注页面或区域”；不按项目名、文件名或功能名猜 `page/container`。
- 不可读（未登记、短边 < 320px、源文件缺失）为 `IMAGE_SOURCE_UNREADABLE` 阻塞：重新登记或补文字需求，不凭文件名推测内容。

## 界面建模

- `prd.uiModel` 从任意来源抽取控件组：`label`、`control`、`options[].selected`、`optionCount`、`container`、`page` 与逐行证据；它描述渲染，不是接口结论。
- `shape="collection"` 表示同构选择组 ≥2，先分两类，禁止按控件逐个造接口：
  - **设置/口径/选项面板**（选项由服务端下发）：一个**无请求参数的选项查询**，用 `requirements[].optionQuery` 声明 `GET`、分组与选项，响应为 `list[]` 的 `query_name/resource_type/options/has_more`（选项含 `value/label/meta.scope_code`）。选择值不进入该请求，也不回显成响应；报表重查另判。
  - **有结果区的筛选面板**：选择组作为查询请求参数，响应只写结果区可见字段；结果区未展示时才用 `dataNeeds[].sourceGap`，不挪到写接口。
  - 只有明确“保存/提交/持久化/再次打开仍生效”证据才加整体保存接口；“应用/确定/查询/筛选”不是保存证据。
- 字段按组建模：组 → 对象或 `items[]` 条目，读写枚举取值一致。未覆盖的组汇总为一条缺口；不要逐条刷屏。`optionQuery` 已生成字段时不再另写 `fields`。

## 需求归属与前端交互

接口由“哪个页面、做了什么、看到什么”推出，不从名词抽取。需服务端存/取 → `api`；本页展示或纯本地交互 → `frontend-only`；需服务端但无字段/方法/路径 → `api` 加待确认；看不懂 → `pending`（回原文再判，写清缺什么）。

每个 `api` 需求必须回答四件事，缺一件即 `INTERACTION_NOT_MODELED`：

| 要素 | 回答什么 | 反例 |
|---|---|---|
| `page` | 页面 / 弹窗 / 入口 | “系统”“后台” |
| `trigger` | 触发动作：点击、进页、change、定时、滚动 | “使用该接口” |
| `outcome` | 成功后用户看得见什么 | “返回成功”（技术结果不是可见结果） |
| `failures` | 失败时看到什么、能否重试 | 有据却省略 |

前置条件写 `preconditions`：登录态、权限角色、已选项、数据状态，有据才写。按操作查漏项：`read` + 对象数组 → 三态（loading/empty/error）、分页键与 total、筛选重置；`read` + 路径参数 → 不存在时的表现、返回后列表刷新；小枚举无筛选 → 缓存与选中回填；`create`/`update` → 提交后去向、重复提交防护；`delete` → 二次确认、删除后列表与选中项处理；`export` → 同步或异步及轮询下载；`upload` → 进度、大小与类型限制、失败重试；`auth` → 失败锁定、跳转、token 失效重放；定时/轮询 → 停止条件、页面隐藏时是否继续。设置/偏好类弹窗（口径、单位、显示列等）另查：生效范围、首次无配置的默认值、恢复默认、能否全不选、取消是否回滚，以及该配置对下游报表的影响（随查询下发还是服务端生效）。

副作用必须写清：`refresh`、`invalidate`、`navigate`、`close`、`reset-form`、`keep-query`、`clear-selection`、`poll`、`retry`。写操作后没有任何副作用即用户看不到变化，属阻塞项。三个高频错误：把 Demo 的 `onSuccess: fetchList()` 写成“该接口用于刷新列表”（因果倒置，只能写“页面在新增成功后重新查询列表”）；把折叠、格式化、本地校验造成接口；把仅 import 或条件渲染的组件当触发事件（那是使用位置，须有事件绑定才算触发证据）。

设置/口径/选项面板先判选项字典查询：选项由服务端下发时，建一个无请求参数的 GET 查询，响应为分组选项，选择值不进入请求；`应用/确定` 后的报表重查另判，结果区未展示时不塞进该接口、也不记成该查询缺口。有结果区的筛选面板才把选择组作为查询参数，响应只写可见结果；只有持久化或再次打开仍生效的证据才建写接口。

## 分析与证据

1. 先读 `read_analysis` 的 `digest`（来源、`uiModel`、章节、场景、需求、字段与待确认项）；再按 `focus` 逐字读 `sources`/`sections`，全文从 0 用 `limit=12000` 读到 `nextOffset=null`，不带 `query`。有 Demo 再读 `sourceRecords` 与事件。验证用 `build_contract`/`render_contract_md`（不落盘），不用 `run_pipeline` 当探针（成功运行会新建整套产物）。
2. 按页面/入口归纳触发、前置条件、结果与异常，覆盖查询、写入、文件、权限和状态；逐章节/场景显式归属 `api`、`frontend-only`、`pending`，保留 PRD 独有需求，不为纯前端造接口。
3. 补充 `businessAnalysis`：绑定 `prdHash`，有 Demo 才带 `demoHash`；每项含唯一 `id`、`name`、`disposition`、`reason`、`evidence`，用 `targets` 关联章节/场景 ID、需求 key、请求或事件；接口项补 `frontend` 的 `page/trigger/outcome`，有据才写 `preconditions/failures`。
4. 证据须来自本次采集，文件、行范围和摘录一致；拒绝过期 hash、虚构引用/使用位置、未知目标和歧义归属。事件或使用位置不代表调用链确认。
5. 同一需求的跨组件候选可合并，不同显式请求与歧义项分别保留。来源名沿用原技术名；新英文名用 `fields[].design={sourceLabel,reason}`，`sourceLabel` 须在引用中，新 key 优先 `camelCase` 并标为建议。

### 业务补充的硬约束

`businessAnalysis` 是严格结构：多一个键或少一个必填标量都会被整体拒绝，新版本报错会给出 `路径: 原因` 并一次列出多条。提交前对齐这五条，可避免整包重发：

1. `targets` 只能引用 `ingest_prd`/`ingest_demo` 返回过的 ID（section/scenario id、need key、来源已声明的 `METHOD /path`、Demo request/interaction id）；自己设计的路径不是 target。
2. 引用 section/scenario 时，该行引文必须出现在同一条需求的 `evidence` 里，目标与引文同行对齐。
3. 带 `fields` 的需求只能有一个 API target，字段方向由它判定；同时引用多个接口会被拒绝。
4. 字段名要么字面出现在自己的 `evidence.quote` 里，要么给 `design.sourceLabel`（`sourceLabel` 也必须在引文里）。响应统一 `{ code, message, data }`，业务字段在 `data`；请求体与 `data` 同构。`source:"convention"` 绑定不到 PRD 证据时删掉整组字段。
5. 证据涉及读取或提交时不能标 `frontend-only`（会被判为压制显式接口）；判不准用 `pending`。

`read_analysis` 只能读当前分析类型的视图：PRD 分析没有 `inventory`/`quality`/`coverage`，这些来自 `run_pipeline` 的结果；越界调用会返回可读视图清单。

### 字段核查

- 先列 `requirements[].dataNeeds`：每项含唯一 `id`、业务 `label`、`direction`、完整 `fieldPaths` 和 `evidence`；未设计字段用空路径记录，不能删掉数据需求。
- 设置/口径面板用 `optionQuery` 声明选项查询：分组/选项文案须来自 `uiModel` 或引文，`value`/`scopeCode` 是显式设计；只允许 `api/read`，不再写请求字段、同构响应字段或重复 `fields`，报表重查参数另列。
- 再用 `fields[].path` 建模对象、全部子字段、数组 `$item`、联合变体、动态字典键值。请求/响应方向不明时保留待归属；完整示例不代替字段结构。
- 保留类型、必填/必返、可空、枚举、分页、排序、汇总、权限、状态和错误规则。`example` 保留完整对象及异构数组；不由示例/mock 推断必填性。未知类型用 `unknown`，JSON 用 `null` 占位；语义补充置信度不超过 0.65。
- 原文要求服务端配置表头时，核对 `column/columns` 原名、唯一列键、指标/多日变体、顺序、显示名、单位/精度，以及行、汇总、排序键对应关系；空数据/空值/缺失指标规则无依据则待确认。不能给每个列表自动注入表头。
- `field-audit` 的 `missing/ambiguous/incomplete` 表示缺设计/唯一接口、归属歧义、结构不完整；`source-gap` 表示来源未展示；`modeled` 只说明已声明需求有对应字段。`checklist`、`undeclaredRequirements` 暴露未声明清单，不猜字段，也不为消除提示造字段。
- `dataNeeds[].sourceGap` 仅用于来源未展示的数据（如只有筛选面板、没有结果区）。空 `fieldPaths` + `sourceGap` 是明确缺口，不是“没有数据需求”；strict 不发布，draft 保留。无 `sourceGap` 的空路径仍按缺设计处理，不能拿缺口规避核查。
- `type` 只有 `string`/`int`/`number`/`boolean`/`unknown`/`object`/`array`/`union`。日期、时间、金额、文件统一 `string`，格式与精度写进 `desc`；`object` 必须有 `children`，`array.items.name` 必须是 `$item`，`union.variants[].name` 必须是 `$variant` 且至少 2 个；`unknown` 是阻塞项，不是安全出口。
- `path` 只写结构：数组用 `$item`、联合用 `$variant`、动态字典键保留一层 `$item` 并在 `desc` 说明键含义；HTTP 位置写 `location`，不写进 `path`。
- 四个事实分开写：`type` 看声明/Demo/示例（示例只给候选）、`required` 只认显式声明、`nullable` 要显式允许 null、`enum` 要显式列出（`0/1` 布尔语义需有据）。必填性无据写保守值并记录，不用猜测消除 `FIELD_FACT_UNCONFIRMED`。
- 双向核对：每个 `fieldPaths` 能在 `fields` 找到，每个业务字段能回溯到数据需求；找不到归属通常是需求漏列。
- 反例：示例出现 `total` 就写 `required: true`；把 `data.list` 拍平成 `list`；把响应包裹当业务字段；请求参数只写 `{}`（未识别参数不等于无参数）；数组建模成 `object`；枚举只写 `0/1` 不写语义。

### 质量与准确性

- 发布前读 `quality`、`inventory`、`field-audit`、`endpoints`、`coverage` 并回原文解决。`apiInventory` 保留名称、作用、操作、方法/路径、依据、位置与 `source-declared/prd-only/candidate/pending`；`/__proposal/` 不是真实地址。`coverage` 核对去向与文件支持，`known-items-accounted` 不代表完整理解；`attributed` 为已归属接口、等级仍候选，不逐项核对，`candidate` 为未判定项；`quality` 独立检查语义补充、章节/场景核对、交互、待归属、漏字段、未知类型与不支持文件。
- `qualityMode: "draft"` 保存未验证草稿；`strict` 有阻塞则不发布、不覆盖旧文档；未知必填/必返与解析限制保留警告。`draft/needs-review/checks-passed` 是检查状态，`accuracyClaim: "not-measured"` 不变。
- 不以随意关联章节、错判纯前端或漏列数据需求绕过门禁；结构、引用、置信度、工程测试和人工确认都不证明业务准确率。审核绑定项目、作用域与 baseline/revision，排他写入，须真人提供 `confirmed: true`、`confirmedBy`、`reason`；确认不提高置信度、不消除阻塞，Agent 不替人审批。
- 审核队列只收决策点：候选接口、解析歧义、未归属、命名冲突。需求推导的低置信字段折叠为接口级 `LOW_CONFIDENCE_FIELDS×n`；Demo 观测字段保留字段项以支持 `correct`。
- 调优用经授权真实标注（审核人、时间、来源 hash），按项目分离调优集与独立验收集，覆盖 CRUD、权限/状态/异常、嵌套/动态报表与多来源冲突。冻结来源、标注、提示词与模型/采样配置，多次运行比较静态抽取与 Agent 补充，跟踪接口/字段 precision、recall、事实错误、无据输出、未决项与关键漏项；均值提升不抵消关键退化。

## 质量码

`quality.issues[].code` 是修复入口，改完必须重新构建，不手改分析 JSON。`status` 判定：无可用 `businessAnalysis` → `draft`；存在 blocking → `needs-review`；无 blocking → `checks-passed`。

- `SEMANTIC_ANALYSIS_MISSING`（blocking）：缺少可用的 `businessAnalysis.requirements`。逐章节、逐场景产出 requirement 并绑定当前 `prdHash`，不用零散字段或 Demo 请求凑数。
- `SOURCE_NOT_REVIEWED`（blocking）：某章节未被任何 requirement 的 `targets` 命中，或引文未覆盖整节。补 requirement 与 `targets`；半覆盖不算核对。
- `SCENARIO_NOT_REVIEWED`（blocking）：`frontendScenarios` 或 `needs` 推导出的场景未被核对。逐场景给 `disposition` 与理由，不合并成一条。
- `INTERACTION_NOT_MODELED`（blocking）：接口关联 requirement 缺 `frontend`。补 `page/trigger/outcome`，有据再补 `preconditions/failures`。
- `API_NOT_MODELED`（blocking）：`coverage` 仍有 `pending` 项，或契约完全没有接口。逐条判为 api / frontend-only 并写理由；纯前端需求也不得发布空文档。
- `FIELD_NOT_MODELED`（blocking）：字段 `type` 为 `unknown`，或 `field-audit` 出现 `missing/ambiguous/incomplete`。回原文补类型与结构，无法确定时保留 `unknown` 并在需求说明写缺什么依据。
- `WRITE_WITHOUT_PERSISTENCE_EVIDENCE`（blocking）：写接口的引文只有“应用/确定”类按钮，未声明保存或持久化。若“应用”只是按当前口径重查，改为查询接口；若确实保存，补保存/提交/再次打开仍生效的证据，不能把“应用”当保存。
- `QUERY_CONTRACT_NOT_MODELED`（blocking）：查询接口请求/响应未独立建模，或声称回显已保存配置但来源没有保存/读取证据，或查询响应复用了无持久化证据的写接口请求。补查询请求、可见响应或来源缺口。
- `OPTION_QUERY_NOT_MODELED`（blocking）：口径/设置面板把选项选择值放进查询请求、响应为空或无可渲染选项。改为无请求参数的选项查询，报表重查另建接口。
- `SOURCE_GAP_UNRESOLVED`（blocking）：`dataNeeds` 以 `sourceGap` 明确记录来源未展示的数据。strict 不发布；draft 可保留并在需求缺口列出。补来源或调整接口范围，不造字段。
- `FIELD_FACT_UNCONFIRMED`（warning）：`required === null` 或标记 `x-required-unknown`/`x-required-from-example`。同一接口的未确认必填/必返聚合成一条并列出字段，不逐字段刷屏；查显式校验规则或需求声明，仍无据保持未确认，不用示例“确认”。
- `RESTFUL_STYLE_DRIFT`（warning）：路径含 `get/query/create/update/delete/save` 等动作动词。改为资源名 + HTTP 方法，不把动作写进路径。
- `NAMING_CONVENTION_DRIFT`（warning）：契约声明的 `namingStyle` 与实际字段名不一致（如声明 `snake_case` 却输出 `camelCase`）。统一命名或改约定，不用警告长期掩盖。
- `SOURCE_LIMITATION`（warning；`unsupported` 为 blocking）：非通用限制在文档说明保留；未提供字段表/接口路径等通用缺失只声明一次，不逐条刷屏；blocking 项在 `需求缺口` 逐文件列出。
- `EVIDENCE_RANGE_LOOSE`（warning）：`evidence.loc` 行范围远大于引文（≥10 行且超过引文行数 4 倍）。收窄到真正包含该句的行。
- `IMAGE_TRANSCRIPT_UNVERIFIED`（warning）：存在图片证据。不可消除，转写忠实性只能人审，不通过改写 quote 或删证据“消除”。
- `IMAGE_REGION_MISSING`（warning）：图片证据缺 `region` 或区域越界。补像素坐标（左上原点，`x+w`、`y+h` 不超登记尺寸），无法定位则移除该证据。
- `IMAGE_SOURCE_UNREADABLE`（blocking）：图片未登记、短边 < 320px 或源文件不可用。重新登记或补文字需求，不用占位图或凭记忆重写。

修复顺序：先 `SEMANTIC_ANALYSIS_MISSING`，再 `SOURCE_NOT_REVIEWED`/`SCENARIO_NOT_REVIEWED`，再 `API_NOT_MODELED`，再 `INTERACTION_NOT_MODELED`，再 `WRITE_WITHOUT_PERSISTENCE_EVIDENCE`/`QUERY_CONTRACT_NOT_MODELED`/`OPTION_QUERY_NOT_MODELED`，最后 `FIELD_NOT_MODELED`/`SOURCE_GAP_UNRESOLVED`/`FIELD_FACT_UNCONFIRMED`；`SOURCE_LIMITATION` 无法消除时如实记录。任何一步都不允许删需求、删接口、把 blocking 改成 warning 或伪造 evidence。

## 输出格式规范

直接使用[模板](./templates/frontend-confirmation.v0.1.md)及渲染结果，结构冻结，不另写简版、重排、改编号或增全局约定/审核记录/附录；技术 key 英文；精简重复文字，不压缩契约

固定顺序：`文档说明`（证据等级、一次性候选边界、问题数、质量状态）-> `接口需求总览` -> `前端交互与接口映射` -> 按新增/删除/修改/查询及实际业务动作分组的接口详情 -> 有实际缺口才输出 `需求缺口`。不显示空组/空表；同一免责声明不在逐接口、逐字段重复。

`需求状态` 仅四种：`需求依据`（无实现证据）、`PRD 要求，Demo 未实现或未关联`、`候选接口，边界待确认`、`源码声明，发布状态待确认`。同因只留一条；来源级缺失在文档说明声明一次，不进入 `需求缺口`。

表头：

- 总览：`编号 | 操作 | 接口需求 | 请求方式 | 作用 / 触发位置 | 需求状态`
- 映射：`页面 / 控件 | 交互 / 使用场景 | 接口需求 | 关联状态 | 来源位置`
- 请求：`参数 | 类型 | 必填 | 说明 | 约束 / 状态 | 来源 / 使用位置`
- 响应：`参数 | 类型 | 必返 | 说明 | 约束 / 状态 | 来源 / 使用位置`
- 列裁剪：`约束 / 状态` 全空、`来源 / 使用位置` 全同值时该列不渲染，来源在表下写一次“全部字段来源：…”。
- 同构复用：请求体与响应 `data` 完全同构且 ≥3 项时只定义一次，后出现的接口写“与 EP-xxx 的请求/响应字段同构（n 项）”，只列差异。

逐接口：**作用 -> 请求方式 -> 接口路径 -> 请求格式 -> 业务依据 -> 使用位置 -> 请求参数 -> 请求示例 -> 响应参数 -> 响应结构示例 -> 需求说明（真实未决项）。**

- 映射区分真实事件、仅使用位置、候选、调用链待核对与纯前端效果。未关联实现时写 `需求页面` 与 `需求依据，实现未关联`，不逐行声明缺少 Demo；有 Demo 仍保留未关联需求。
- 同一页面与同一接口只一行：已说明的页面不再补“使用位置”，按 `页面 / 控件` 去重。`使用位置` 只写 Demo 组件；无实现证据时写“未取得实现证据，仅记录需求来源”。
- 业务依据只展示原文：去 `[IMAGE …]` 包装与 `不确定：` 行，仍按原 `loc` 追溯；无标题来源按首行命名，不并成“PRD”。
- 方法/路径无依据则标建议/待确认；`optionQuery` 已声明方法/路径时直接展示，不再逐接口加“建议/待确认”，全文在文档说明声明一次。RESTful：方法语义化，路径用资源名，动词不入路径；含动词记 `RESTFUL_STYLE_DRIFT`。未识别参数不等于无参数，参数表为空只写一行“未声明…不代表接口无参数”；`optionQuery` 无请求参数时写“**请求参数**：无”，不生成请求示例。查询响应在来源中未展示时写“未获取/来源缺口”，不把写接口请求当成查询响应，也不为填表造字段。
- 请求体只四种：`application/json`、`application/x-www-form-urlencoded`、`multipart/form-data`、`text/xml`；其他格式记不支持，不静默映射。响应统一 `{code,message,data}`，业务字段在 `data`；请求与 `data` 同构，只声明一次
- 设置/口径面板的选项查询：请求参数写“无”，不生成请求示例；响应 `data.list[]` 的分组/取值/`scope_code` 只在文档说明或表下声明一次，不逐字段重复“待确认/建议”。报表重查字段或结果缺口不写到该接口。
- Content-Type 只据显式声明、`JSON.stringify/FormData/URLSearchParams`、原生表单或已声明需求；冲突/建议须标注。
- 请求/响应各用标准 fenced `json`，保留英文 key、层级与真实值。GET 单标量参数不补 URL 示例；复杂数组序列化待确认，上传不伪造二进制
- 来源/位置在接口内说明；hash、审计明细、缓存、历史和审核信息留在“分析文件”。

## 发布与安全

- 先建 `<root>/<project>-<feature>/`（含连字符加 12 位摘要），主文档放根，标题/文件名不加“功能”。`分析文件/` 根只留 6 个文件；评审/运行在 `state/`，补丁与快照在 `runs/`。发布按 manifest 删旧生成文件，保留可复用分析文件、用户文件与历史。
- 先读旧文档，更新用 `publication.updateTarget` 或 `existingFeatureDirectory`，绑定原项目/功能；错误或旧两级目录直接拒绝，不自动迁移。
- 输入根用 `outputs.outputRootDirectory`；其他目录别名是 `featureDirectory`，路径用返回值。省略 `feature` 时新运行用 `project`，已有目录从 manifest 恢复。
- 发布 `created/updated/unchanged`；相同内容不重写主文档、不新增历史；只清理 manifest 追踪的旧比较文件并报告 `removedLegacyFiles`。重生成不合并手工润色；业务补充进契约。
- 输入支持和限额见 README。不执行 Demo/宏；工具侧不 OCR，图片由 Agent 转写并绑定；不把可读 TS 误报为 React。未知表达式、运行时调用图、动态 DOM/路由、复杂数据流与 alias 保留未知项。
- 默认离线，`--offline/MCP_OFFLINE=1` 在 DNS 前禁 URL 和通知。联网仅处理显式公共 HTTP(S) 输入，逐跳校验并固定 DNS，不追外部 `$ref`。
- stdio stdout 仅 MCP，日志 stderr；HTTP 回环、无会话/SSE/OAuth，保留 Host 校验、拒绝浏览器 Origin、body ≤ 32 MiB。源材料、分析与状态同级保护。
