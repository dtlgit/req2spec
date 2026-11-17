# case-01-sign 前端接口需求确认稿 v0.1

> 生成依据：PRD sha256:4737dfc859bb3c5125c44f4426bad847ecab672f71bcaf27539ed2e447103d6a · Demo sha256:3b257b1c85af277854d0c271757868266e219398a54445db29aae591edbf2dd6
> 生成时间：2026-11-03T12:00:00+08:00
> 状态：待前端审核，待后端对齐（工具生成不等于人工确认）

## 0. 全局约定

- 命名风格：snake_case
- 响应包裹（约定，不自动补字段）：{"code":"int","msg":"string","data":"object"}
- 分页结构（约定，不自动补字段）：{"page":"int","page_size":"int","total":"int","list":"array"}
- 鉴权：待确认
- 时间格式：待确认

## EP-001 sign-panel display（提案） `GET /__proposal/sign-panel/display`

**页面/场景**：sign-panel
**路径可信度**：0.30（占位提案，不是后端真实路径）
**前端使用位置**：
- [sign-panel.vue:L10](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:10>) · sign-panel · 展示

**请求参数**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 待确认 | - | - | - | - | - | 未取得可明确归属的字段 | - | - |

**响应字段**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| points | int |  | 是 | 否 | {"enum":\[\],"example":10} | 展示字段 points（业务含义待 PRD 确认） | 展示 · sign-panel\#sign-panel.vue:L10 | [sign-panel.vue:L4](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:4>) · demo-mock · 0.90 |

**前端假设**
- 不自动注入响应包裹、分页字段或业务状态；全局约定是待确认建议。
- 按页面 sign-panel 的 display 用途聚合；/__proposal/sign-panel/display 是工具占位提案，不是实际后端路径。

**待确认**
- points 必填性仅来自 mock 样本，需后端确认。
- points 缺少明确 PRD 业务说明。
- 接口路径、鉴权、错误码、空态及响应包裹需后端确认。

## EP-002 sign-panel submit（提案） `POST /__proposal/sign-panel/submit`

**页面/场景**：sign-panel
**路径可信度**：0.30（占位提案，不是后端真实路径）
**前端使用位置**：
- [sign-panel.vue:L9](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:9>) · sign-panel · 提交输入

**请求参数**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| sign_date | string | body | 是 | 否 | {"enum":\[\],"example":"2026-11-03"} | 提交输入字段 signDate（业务含义待 PRD 确认） | 提交输入 · sign-panel\#sign-panel.vue:L9 | [sign-panel.vue:L3](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:3>) · demo-mock · 0.90 |

**响应字段**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 待确认 | - | - | - | - | - | 未取得可明确归属的字段 | - | - |

**前端假设**
- 不自动注入响应包裹、分页字段或业务状态；全局约定是待确认建议。
- 按页面 sign-panel 的 submit 用途聚合；/__proposal/sign-panel/submit 是工具占位提案，不是实际后端路径。

**待确认**
- signDate 缺少明确 PRD 业务说明。
- sign_date 必填性仅来自 mock 样本，需后端确认。
- 接口路径、鉴权、错误码、空态及响应包裹需后端确认。

## 附录 A · 待后端确认清单

| # | 接口 | 问题 | 影响 | 优先级 |
|---|---|---|---|---|
| 1 | 全局 | PRD 未提供可明确识别的字段表；自然语言保留为业务证据，不自动编造字段。 | 语义/覆盖需评审 | 待评审 |
| 2 | 全局 | PRD 未明确接口边界或路径，需结合 demo 使用位置形成待确认提案。 | 语义/覆盖需评审 | 待评审 |
| 3 | 全局 | PRD 未显式覆盖幂等约定，需产品/后端确认。 | 语义/覆盖需评审 | 待评审 |
| 4 | 全局 | PRD 未显式覆盖并发约定，需产品/后端确认。 | 语义/覆盖需评审 | 待评审 |
| 5 | 全局 | PRD 未显式覆盖空态约定，需产品/后端确认。 | 语义/覆盖需评审 | 待评审 |
| 6 | 全局 | PRD 未显式覆盖错误码约定，需产品/后端确认。 | 语义/覆盖需评审 | 待评审 |
| 7 | EP-001 | points 必填性仅来自 mock 样本，需后端确认。 | sign-panel | 待评审 |
| 8 | EP-001 | points 缺少明确 PRD 业务说明。 | sign-panel | 待评审 |
| 9 | EP-001 | 接口路径、鉴权、错误码、空态及响应包裹需后端确认。 | sign-panel | 待评审 |
| 10 | EP-002 | signDate 缺少明确 PRD 业务说明。 | sign-panel | 待评审 |
| 11 | EP-002 | sign_date 必填性仅来自 mock 样本，需后端确认。 | sign-panel | 待评审 |
| 12 | EP-002 | 接口路径、鉴权、错误码、空态及响应包裹需后端确认。 | sign-panel | 待评审 |

## 附录 B · 字段 → 代码位置索引

| 字段路径 | 原始源码路径 | 代码位置 | 取值依据 |
|---|---|---|---|
| EP-001.response.points | points | [sign-panel.vue:L10](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:10>) | [sign-panel.vue:L4](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:4>) · demo-mock · 0.90 |
| EP-002.request.sign_date | signDate | [sign-panel.vue:L9](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:9>) | [sign-panel.vue:L3](<E:/agent-create/lnterface-analysis/fixtures/reference/case-01-sign/demo/sign-panel.vue:3>) · demo-mock · 0.90 |

## 附录 C · PRD 业务依据

| 分类 | 章节 | 原文 | 位置 |
|---|---|---|---|
| action | Reference Case: Daily Sign-In | Reference Case: Daily Sign-In | L1 |
| action | Reference Case: Daily Sign-In | This is a synthetic engineering fixture, not a historical project or an approved golden case. | L3 |
| action | Sign-In | Sign-In | L5 |
| action | Sign-In | The user submits the selected sign date and displays the awarded points.<br>Whether duplicate sign-in is an error must be confirmed. | L6-7 |
