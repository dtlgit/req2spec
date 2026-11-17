# 证据与 hash 规范

> 规范真源是 `AGENT.md` 的“分析与证据”。本文件只给操作顺序与反例，冲突时以 `AGENT.md` 为准。

## evidence 结构

三类，按 `type` 判别，字段互斥：

| type | 必填 | 用途 |
|---|---|---|
| `prd` | `quote`、`loc`，可选 `file` | 需求原文 |
| `demo` | `file`、`loc`（必须是 `L<数字>` 或 `L<起>-<止>`），可选 `snippet` | Demo 源码 |
| `api-doc` | `document`、`loc`，可选 `quote` | 历史能力，新产物不得生成 |

规划中的第四类 `image` 见 `image-transcript.md`；在 schema 支持前不得写入。

## 硬规则

1. `loc` 是**归一化文本行号**，不是原文件行号。DOCX/XLSX 的行号对应 `sourceDocuments[].locations` 的映射，引用前先核对。
2. `quote` 必须逐字复制，包含标点与换行结构；不得合并两段、不得省略中间内容、不得把多行压成一行。
3. `file` 用采集返回的相对名，不带盘符、不带 `..`。
4. 一个 evidence 只证一件事。跨章节结论写多条 evidence，不写一条长引文。
5. 语义补充的置信度不因"引文存在"而提高；上限 0.65。

## hash 绑定

- `businessAnalysis.prdHash` 必须等于本次 `ingest_prd` 返回的 hash；提供 Demo 时必须同时给 `demoHash`。
- 来源变化会导致 hash 变化，旧 `businessAnalysis` 直接失效并报 `INVALID_INPUT`。正确动作是重新 ingest 并重新绑定，**不是**把旧 hash 改成新值。
- 多来源时 hash 覆盖全部来源的 `{fileName, hash, text}`，任一来源变更即失效。
- hash 只证明"我读的是这一份"，不证明理解正确。

## 常见反例

| 反例 | 问题 | 正确做法 |
|---|---|---|
| `quote: "支持按状态筛选并分页"` 但原文是"支持按状态筛选，列表分页展示" | 改写引文 | 逐字复制原文 |
| `loc: "L1-L200"` 覆盖整个文档 | 引文与位置不匹配 | 定位到真正包含该句的行 |
| 用 `## 订单管理` 标题当 quote 证明有查询需求 | 标题不含需求语义 | 引正文需求句 |
| 从 Demo 的 `axios.get` 反推"PRD 要求该接口" | 因果倒置 | Demo 只作使用位置，需求仍回到 PRD |
| 引用 Demo 中未出现的字段说明"已实现" | 无据 | 标为 PRD 独有并注明 Demo 未实现 |
| 把推断出的英文名写进 quote | 编造 | 用 `fields[].design={sourceLabel,reason}` |

## 二手来源降级

| 来源 | 最高 coverage 状态 | 说明 |
|---|---|---|
| PRD 正文明确声明 | `source-declared` | 一手 |
| Demo 显式请求 | `candidate` | 实现证据，不升级 |
| 图片转写 | `candidate` | 转写不可自动核验 |
| Agent 语义补充 | `candidate` | 需人审 |

`pending` 表示尚未建模，属阻塞项，见 `quality-codes.md`。
