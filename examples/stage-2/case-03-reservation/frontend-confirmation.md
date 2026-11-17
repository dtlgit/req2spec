# case-03-reservation 前端接口需求确认稿 v0.1

> 生成依据：PRD sha256:1c88e7ad8c00b644ce0edf6b32c7c99749ef47d4751f6a8580ea1fc11a884295 · Demo sha256:97eb24cac909540914807aeef730b0f7009af93486461d626c632ea555d367fe
> 生成时间：2026-11-03T12:00:00+08:00
> 状态：待前端审核，待后端对齐（工具生成不等于人工确认）

## 0. 全局约定

- 命名风格：snake_case
- 响应包裹（约定，不自动补字段）：{"code":"int","msg":"string","data":"object"}
- 分页结构（约定，不自动补字段）：{"page":"int","page_size":"int","total":"int","list":"array"}
- 鉴权：待确认
- 时间格式：待确认

## EP-001 reservation submit（提案） `POST /__proposal/reservation/submit`

**页面/场景**：reservation
**路径可信度**：0.30（占位提案，不是后端真实路径）
**前端使用位置**：
- [reservation.html:L6](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:6>) · reservation · 提交输入
- [reservation.html:L7](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:7>) · reservation · 提交输入

**请求参数**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| phone | string | body | 是 | 否 | {"enum":\[\]} | 提交输入字段 phone（业务含义待 PRD 确认） | 提交输入 · reservation\#reservation.html:L6 | [reservation.html:L6](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:6>) · demo-binding · 0.75 |
| platform | string | body | 否 | 否 | {"enum":\["ios","android"\]} | 提交输入字段 platform（业务含义待 PRD 确认） | 提交输入 · reservation\#reservation.html:L7 | [reservation.html:L7](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:7>) · demo-binding · 0.75 |

**响应字段**

| 字段 | 类型 | 位置 | 必填 | 可空 | 枚举/示例 | 说明 | 前端用途 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 待确认 | - | - | - | - | - | 未取得可明确归属的字段 | - | - |

**前端假设**
- 不自动注入响应包裹、分页字段或业务状态；全局约定是待确认建议。
- 按页面 reservation 的 submit 用途聚合；/__proposal/reservation/submit 是工具占位提案，不是实际后端路径。

**待确认**
- phone 缺少明确 PRD 业务说明。
- platform 缺少明确 PRD 业务说明。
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
| 7 | EP-001 | phone 缺少明确 PRD 业务说明。 | reservation | 待评审 |
| 8 | EP-001 | platform 缺少明确 PRD 业务说明。 | reservation | 待评审 |
| 9 | EP-001 | 接口路径、鉴权、错误码、空态及响应包裹需后端确认。 | reservation | 待评审 |

## 附录 B · 字段 → 代码位置索引

| 字段路径 | 原始源码路径 | 代码位置 | 取值依据 |
|---|---|---|---|
| EP-001.request.phone | phone | [reservation.html:L6](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:6>) | [reservation.html:L6](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:6>) · demo-binding · 0.75 |
| EP-001.request.platform | platform | [reservation.html:L7](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:7>) | [reservation.html:L7](<E:/agent-create/lnterface-analysis/fixtures/reference/case-03-reservation/demo/reservation.html:7>) · demo-binding · 0.75 |

## 附录 C · PRD 业务依据

| 分类 | 章节 | 原文 | 位置 |
|---|---|---|---|
| action | Reference Case: Reservation | Reference Case: Reservation | L1 |
| action | Reference Case: Reservation | This is a synthetic engineering fixture, not a historical project or an approved golden case. | L3 |
| action | Reservation | Reservation | L5 |
| action | Reservation | The user submits a phone number and platform and displays the reservation status.<br>The platform is ios or android. The confirmed status is reserved or pending.<br>The campaign title can be absent. | L6-8 |
