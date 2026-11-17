# case-02-list 前端接口需求确认稿 v0.1

> 生成依据：PRD sha256:672ba22bdf004c5ab123bcf6ec2ab9c2ee0f85be055d48e25b20616676db0bfb · Demo sha256:a9e4cb6bf703b2a6e94aa3a70957b535c897ef8ecc9a23b3c2ff6ed67d8f2348
> 生成时间：2026-11-03T12:00:00+08:00
> 状态：待前端审核，待后端对齐（工具生成不等于人工确认）

## 0. 全局约定

- 命名风格：snake_case
- 响应包裹（约定，不自动补字段）：{"code":"int","msg":"string","data":"object"}
- 分页结构（约定，不自动补字段）：{"page":"int","page_size":"int","total":"int","list":"array"}
- 鉴权：待确认
- 时间格式：待确认

## EP-001 rewards display（提案） `GET /__proposal/rewards/display`

**页面/场景**：rewards
**路径可信度**：0.30（占位提案，不是后端真实路径）
**前端使用位置**：
- [rewards.vue:L11](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:11>) · rewards · 展示
- [rewards.vue:L9](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:9>) · rewards · 展示

**请求参数**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 待确认 | - | - | - | - | - | 未取得可明确归属的字段 | - | - |

**响应字段**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| list | array |  | 是 | 否 | {"enum":\[\]} | 展示字段 list（业务含义待 PRD 确认） | 展示 · rewards\#rewards.vue:L11 | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| list\[\] | object |  | 是 | 否 | {"enum":\[\]} | 展示字段 list.$item（业务含义待 PRD 确认） | 展示 · rewards\#rewards.vue:L11 | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| list\[\].id | int |  | 是 | 否 | {"enum":\[\],"example":1} | 展示字段 list.$item.id（业务含义待 PRD 确认） | 展示 · rewards\#rewards.vue:L11 | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| list\[\].name | string |  | 是 | 否 | {"enum":\[\],"example":"Reward"} | 展示字段 list.$item.name（业务含义待 PRD 确认） | 展示 · rewards\#rewards.vue:L11 | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| total | int |  | 是 | 否 | {"enum":\[\],"example":1} | 展示字段 total（业务含义待 PRD 确认） | 展示 · rewards\#rewards.vue:L9 | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |

**前端假设**
- 不自动注入响应包裹、分页字段或业务状态；全局约定是待确认建议。
- 按页面 rewards 的 display 用途聚合；/__proposal/rewards/display 是工具占位提案，不是实际后端路径。

**待确认**
- list 必填性仅来自 mock 样本，需后端确认。
- list 缺少明确 PRD 业务说明。
- list.$item 必填性仅来自 mock 样本，需后端确认。
- list.$item 缺少明确 PRD 业务说明。
- list.$item.id 必填性仅来自 mock 样本，需后端确认。
- list.$item.id 缺少明确 PRD 业务说明。
- list.$item.name 必填性仅来自 mock 样本，需后端确认。
- list.$item.name 缺少明确 PRD 业务说明。
- total 必填性仅来自 mock 样本，需后端确认。
- total 缺少明确 PRD 业务说明。
- 接口路径、鉴权、错误码、空态及响应包裹需后端确认。

## EP-002 rewards submit（提案） `POST /__proposal/rewards/submit`

**页面/场景**：rewards
**路径可信度**：0.30（占位提案，不是后端真实路径）
**前端使用位置**：
- [rewards.vue:L8](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:8>) · rewards · 提交输入

**请求参数**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| page | int | body | 是 | 否 | {"enum":\[\],"example":1} | 提交输入字段 page（业务含义待 PRD 确认） | 提交输入 · rewards\#rewards.vue:L8 | [rewards.vue:L4](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:4>) · demo-mock · 0.90 |

**响应字段**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 待确认 | - | - | - | - | - | 未取得可明确归属的字段 | - | - |

**前端假设**
- 不自动注入响应包裹、分页字段或业务状态；全局约定是待确认建议。
- 按页面 rewards 的 submit 用途聚合；/__proposal/rewards/submit 是工具占位提案，不是实际后端路径。

**待确认**
- page 必填性仅来自 mock 样本，需后端确认。
- page 缺少明确 PRD 业务说明。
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
| 7 | EP-001 | list 必填性仅来自 mock 样本，需后端确认。 | rewards | 待评审 |
| 8 | EP-001 | list 缺少明确 PRD 业务说明。 | rewards | 待评审 |
| 9 | EP-001 | list.$item 必填性仅来自 mock 样本，需后端确认。 | rewards | 待评审 |
| 10 | EP-001 | list.$item 缺少明确 PRD 业务说明。 | rewards | 待评审 |
| 11 | EP-001 | list.$item.id 必填性仅来自 mock 样本，需后端确认。 | rewards | 待评审 |
| 12 | EP-001 | list.$item.id 缺少明确 PRD 业务说明。 | rewards | 待评审 |
| 13 | EP-001 | list.$item.name 必填性仅来自 mock 样本，需后端确认。 | rewards | 待评审 |
| 14 | EP-001 | list.$item.name 缺少明确 PRD 业务说明。 | rewards | 待评审 |
| 15 | EP-001 | total 必填性仅来自 mock 样本，需后端确认。 | rewards | 待评审 |
| 16 | EP-001 | total 缺少明确 PRD 业务说明。 | rewards | 待评审 |
| 17 | EP-001 | 接口路径、鉴权、错误码、空态及响应包裹需后端确认。 | rewards | 待评审 |
| 18 | EP-002 | page 必填性仅来自 mock 样本，需后端确认。 | rewards | 待评审 |
| 19 | EP-002 | page 缺少明确 PRD 业务说明。 | rewards | 待评审 |
| 20 | EP-002 | 接口路径、鉴权、错误码、空态及响应包裹需后端确认。 | rewards | 待评审 |

## 附录 B · 字段 → 代码位置索引

| 字段路径 | 原始源码路径 | 代码位置 | 取值依据 |
|---|---|---|---|
| EP-001.response.list | list | [rewards.vue:L11](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:11>) | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| EP-001.response.list\[\] | list.$item | [rewards.vue:L11](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:11>) | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| EP-001.response.list\[\].id | list.$item.id | [rewards.vue:L11](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:11>) | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| EP-001.response.list\[\].name | list.$item.name | [rewards.vue:L11](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:11>) | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| EP-001.response.total | total | [rewards.vue:L9](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:9>) | [rewards.vue:L5](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:5>) · demo-mock · 0.90 |
| EP-002.request.page | page | [rewards.vue:L8](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:8>) | [rewards.vue:L4](<E:/agent-create/lnterface-analysis/fixtures/reference/case-02-list/demo/rewards.vue:4>) · demo-mock · 0.90 |

## 附录 C · PRD 业务依据

| 分类 | 章节 | 原文 | 位置 |
|---|---|---|---|
| unknown | Reference Case: Reward List | Reference Case: Reward List | L1 |
| unknown | Reference Case: Reward List | This is a synthetic engineering fixture, not a historical project or an approved golden case. | L3 |
| unknown | List | List | L5 |
| unknown | List | The user selects a page and displays reward IDs and names with the total count.<br>An empty list is valid. | L6-7 |
