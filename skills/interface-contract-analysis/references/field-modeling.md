# 字段建模规范

> 规范真源是 `AGENT.md` 的“字段核查”。本文件只给操作顺序与反例，冲突时以 `AGENT.md` 为准。

## 顺序：先数据需求，后字段树

主链路第三环是"数据需求"，第四环才是"完整契约"。字段是本文件主题，但不得跳过数据需求直接建模：

1. `requirements[].dataNeeds`：每项含唯一 `id`、业务 `label`（中文业务名，不是英文键）、`direction`、完整 `fieldPaths`、`evidence`。
2. `fieldPaths` 用与字段一致的路径语法（`$item`、`$variant`、动态键）；未设计时用空数组显式记录缺口。
3. `field-audit` 中 `missing` = 有数据需求但无对应字段，`ambiguous` = 归属到多个接口，`modeled` 才表示已对齐。
4. 双向核对：每个 `dataNeeds.fieldPaths` 能在 `fields` 中找到；每个业务字段能回溯到某条数据需求。找不到归属的字段通常是需求漏列。

写字段前先问：这条字段服务于哪条数据需求？答不出来就先补 `dataNeeds`，不要直接加字段。

## type 只有八种

`string`、`int`、`number`、`boolean`、`unknown`、`object`、`array`、`union`。

- 类型不明用 `unknown`，并用 `null` 占位示例。`unknown` 是 blocking 项（`FIELD_NOT_MODELED`），不是安全出口。
- 日期、时间、金额、文件统一 `string`，在 `desc` 或约束里写格式与精度，不新造类型。
- `object` 必须给 `children`；`array` 的 `items.name` 必须为 `$item`；`union` 的 `variants[].name` 必须为 `$variant` 且至少 2 个。

## path 只写结构，不写业务分类

- `path` 由字段名逐级构成，数组用 `$item`，联合用 `$variant`：`orders.$item.status`、`result.$variant.amount`。
- 不把 HTTP 位置写进 path（`query.page`、`body.name` 都是错的）；位置用 `location`。
- 动态字典键值保留一层 `$item`，在 `desc` 说明键的业务含义（如"以 product_id 为键"）。

## 四个事实分开写

| 事实 | 字段 | 判定依据 |
|---|---|---|
| 类型 | `type` | 显式声明、Demo 类型、示例值；示例只能给"候选类型" |
| 必填/必返 | `required` | 只认显式声明（必填表、校验规则、`required: true`）。示例/mock 出现 ≠ 必填 |
| 可空 | `nullable` | 显式允许 null、或后端约定有据 |
| 枚举 | `enum` | 显式列出。`0/1` 布尔语义需有据，不自行映射 |

必填性无据时：`required` 写保守值并在 `需求说明` 或 `unknowns` 记录，不猜测；`FIELD_FACT_UNCONFIRMED` 只到 warning，但不得用猜测消除。

## 建模检查清单

逐接口、逐方向过一遍：

- [ ] 每个对象字段都有 `children`，且子字段完整（不是只写第一层）
- [ ] 数组元素结构完整，不把 `items` 写成 `string` 了一批了事
- [ ] 联合类型按变体拆分，不合并成"字段很多的对象"
- [ ] 请求与响应分别建模，不复用同一份字段树
- [ ] 分页：请求有 `page/pageSize` 或游标，响应有 `total/hasMore` 中至少一个（按来源）
- [ ] 排序：字段名、方向、默认值有据才写
- [ ] 汇总：行合计/列合计/总计的对应关系明确，不混用
- [ ] 状态与权限：状态机取值、可见性由谁决定，有据才写
- [ ] 错误：业务错误码/文案位置按来源，不注入 `code/msg/data`

## 表格类需求（最容易做错）

需求写"按配置展示表头"时，必须核对：

1. `column` / `columns` 的原名与唯一列键（不是显示名）；
2. 指标、多日变体、环比同比等列变体；
3. 列顺序与显示名；
4. 单位与精度；
5. 行数据、汇总行、排序键的对应关系；
6. 空数据、空值、缺失指标的规则（无据则列为待确认）。

不得给每个列表自动注入表头字段；只有需求明确要求"可配置表头"时才建模。

## 命名

- 已有英文键沿用来源写法，不改大小写风格。
- 新 JSON 键用 `camelCase`，且必须通过 `design = { sourceLabel, reason }` 声明为建议，`sourceLabel` 必须出现在证据里。
- 中文只出现在 `desc`、`需求说明`、业务依据，不出现技术键。

## 反例

| 反例 | 问题 |
|---|---|
| 响应示例里出现 `total`，就把 `required: true` | 示例不自证必返 |
| 把 `data.list` 直接拍平成 `list` | 丢失真实包裹层级 |
| 统一给所有响应加 `{code, msg, data}` | 编造包裹 |
| 请求参数只写 `{}` | 未识别参数 ≠ 无参数 |
| 数组建模成 `type: "object"` | 结构错误，字段审计必失败 |
| 枚举只写 `0`、`1` 不写语义 | 后端无法对齐 |
