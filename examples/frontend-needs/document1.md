# product-crud功能前端接口需求说明书 v0.1

> 生成依据：PRD sha256:e996942d6f107c92c196f12667cdc1871436817cd28492d2dd3dacb0e00f629a · Demo sha256:19c3722b573adce1baad324aef465ac16f7c2cbea457eace6df606c3387e8095
> 生成时间：2026-11-04T00:00:00Z

本文根据 PRD 业务需求和 Demo 页面控件整理前端需要的接口，作为后端设计与联调对齐的输入。示例仅表达字段结构，不代表已发布接口。

## 接口需求总览

| 编号 | 操作 | 接口需求 | 作用 | 请求参数 | 响应参数 |
|---|---|---|---|---|---|
| EP-005 | 新增 | 新增产品 | 菜单1 · 新增产品表单 | product_name | 待确认 |
| EP-001 | 删除 | 删除产品 | 菜单1 · 删除产品表单 | product_id | 待确认 |
| EP-004 | 修改 | 修改产品 | 菜单1 · 修改产品表单 | product_id、product_name | 待确认 |
| EP-002 | 查询 | 查询产品列表 | 菜单1 · 产品列表 | page、product_id | list\[\].product_id、list\[\].product_name |
| EP-003 | 查询 | 查询产品筛选项 | 菜单1 · 产品选择框 | account_id | products\[\].product_id、products\[\].product_name |

## 新增接口

### EP-005 新增产品

**作用**：菜单1 · 新增产品表单
**接口**：POST /__proposal/menu1/create/need%3A28（占位提案，实际方法和路径待后端确认）

**业务依据**

| 分类 | 需求说明 | PRD 位置 |
|---|---|---|
| 业务操作 | 新增产品 | [prd.md:L28](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:28>) |
| 业务操作 | 作用：新增产品表单。 | [prd.md:L29](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:29>) |

**使用位置**

- [menu1.vue:L28](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:28>) · menu1

**请求参数**

| 参数 | 类型 | 必填 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| product_name | string | 是 | 产品名称 | 位置：body；原始字段：productName | PRD：[prd.md:L33](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:33>)；[menu1.vue:L28](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:28>) |

**请求示例（body 参数结构）**

```json
{
  "product_name": "产品名称示例"
}
```

**响应参数**

| 参数 | 类型 | 必返 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| 未明确 | - | - | 未取得可明确归属的参数，不代表无参数 | - | - |

## 删除接口

### EP-001 删除产品

**作用**：菜单1 · 删除产品表单
**接口**：DELETE /__proposal/menu1/delete/need%3A43（占位提案，实际方法和路径待后端确认）

**业务依据**

| 分类 | 需求说明 | PRD 位置 |
|---|---|---|
| 业务操作 | 删除产品 | [prd.md:L43](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:43>) |
| 业务操作 | 作用：删除产品确认按钮。 | [prd.md:L44](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:44>) |

**使用位置**

- [menu1.vue:L35](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:35>) · menu1

**请求参数**

| 参数 | 类型 | 必填 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| product_id | string | 是 | 待删除产品ID | 位置：body；原始字段：productId | PRD：[prd.md:L48](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:48>)；[menu1.vue:L35](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:35>) |

**请求示例（body 参数结构）**

```json
{
  "product_id": "P001"
}
```

**响应参数**

| 参数 | 类型 | 必返 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| 未明确 | - | - | 未取得可明确归属的参数，不代表无参数 | - | - |

## 修改接口

### EP-004 修改产品

**作用**：菜单1 · 修改产品表单
**接口**：PATCH /__proposal/menu1/update/need%3A35（占位提案，实际方法和路径待后端确认）

**业务依据**

| 分类 | 需求说明 | PRD 位置 |
|---|---|---|
| 业务操作 | 修改产品 | [prd.md:L35](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:35>) |
| 业务操作 | 作用：修改产品表单。 | [prd.md:L36](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:36>) |

**使用位置**

- [menu1.vue:L31](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:31>) · menu1
- [menu1.vue:L32](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:32>) · menu1

**请求参数**

| 参数 | 类型 | 必填 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| product_id | string | 是 | 产品ID | 位置：body；原始字段：productId | PRD：[prd.md:L40](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:40>)；[menu1.vue:L31](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:31>) |
| product_name | string | 是 | 产品名称 | 位置：body；原始字段：productName | PRD：[prd.md:L41](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:41>)；[menu1.vue:L32](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:32>) |

**请求示例（body 参数结构）**

```json
{
  "product_id": "P001",
  "product_name": "产品A"
}
```

**响应参数**

| 参数 | 类型 | 必返 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| 未明确 | - | - | 未取得可明确归属的参数，不代表无参数 | - | - |

## 查询接口

### EP-002 查询产品列表

**作用**：菜单1 · 产品列表
**接口**：GET /__proposal/menu1/read/need%3A15（占位提案，实际方法和路径待后端确认）

**业务依据**

| 分类 | 需求说明 | PRD 位置 |
|---|---|---|
| 查询需求 | 查询产品列表 | [prd.md:L15](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:15>) |
| 查询需求 | 作用：菜单1产品列表，产品筛选后分页查询。 | [prd.md:L16](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:16>) |

**使用位置**

- [menu1.vue:L19](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:19>) · menu1
- [menu1.vue:L22](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:22>) · menu1
- [menu1.vue:L25](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:25>) · menu1

**请求参数**

| 参数 | 类型 | 必填 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| page | int | 是 | 当前页码 | 位置：query | PRD：[prd.md:L21](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:21>)；[menu1.vue:L22](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:22>) |
| product_id | string | 否 | 筛选产品ID | 位置：query；原始字段：productId | PRD：[prd.md:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:20>)；[menu1.vue:L19](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:19>) |

**请求示例（query 参数结构）**

```json
{
  "page": 1,
  "product_id": ""
}
```

**响应参数**

| 参数 | 类型 | 必返 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| list | array | 待确认 | 产品列表 | 必返性仅来自样本，待确认 | Demo 样本：[menu1.vue:L4](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:4>)；[menu1.vue:L25](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:25>) |
| list\[\] | object | 待确认 | 产品列表 | 必返性仅来自样本，待确认 | Demo 样本：[menu1.vue:L4](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:4>)；[menu1.vue:L25](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:25>) |
| list\[\].product_id | string | 是 | 产品ID | 原始字段：list\[\].productId | PRD：[prd.md:L25](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:25>)；[menu1.vue:L25](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:25>) |
| list\[\].product_name | string | 是 | 产品名称 | 原始字段：list\[\].productName | PRD：[prd.md:L26](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:26>)；[menu1.vue:L25](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:25>) |

**响应结构示例**

```json
{
  "list": [
    {
      "product_id": "P001",
      "product_name": "产品A"
    }
  ]
}
```

### EP-003 查询产品筛选项

**作用**：菜单1 · 产品选择框
**接口**：GET /__proposal/menu1/read/need%3A3（占位提案，实际方法和路径待后端确认）

**业务依据**

| 分类 | 需求说明 | PRD 位置 |
|---|---|---|
| 查询需求 | 查询产品筛选项 | [prd.md:L3](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:3>) |
| 查询需求 | 作用：菜单1产品选择框，按账号获取可选产品。 | [prd.md:L4](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:4>) |

**使用位置**

- [menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) · menu1

**请求参数**

| 参数 | 类型 | 必填 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| account_id | string | 是 | 账号ID | 位置：query；PRD 要求，Demo 未实现 | PRD：[prd.md:L8](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:8>) |

**请求示例（query 参数结构）**

```json
{
  "account_id": "账号ID示例"
}
```

**响应参数**

| 参数 | 类型 | 必返 | 说明 | 约束 / 状态 | 来源 / 使用位置 |
|---|---|---|---|---|---|
| products | array | 待确认 | 产品 | 必返性仅来自样本，待确认 | Demo 样本：[menu1.vue:L3](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:3>)；[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) |
| products\[\] | object | 待确认 | 产品 | 必返性仅来自样本，待确认 | Demo 样本：[menu1.vue:L3](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:3>)；[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) |
| products\[\].product_id | string | 是 | 产品ID | 原始字段：products\[\].productId | PRD：[prd.md:L12](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:12>)；[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) |
| products\[\].product_name | string | 是 | 产品名称 | 原始字段：products\[\].productName | PRD：[prd.md:L13](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/prd.md:13>)；[menu1.vue:L20](<E:/agent-create/lnterface-analysis/fixtures/stage-2/product-crud/demo/menu1.vue:20>) |

**响应结构示例**

```json
{
  "products": [
    {
      "product_id": "P001",
      "product_name": "产品A"
    }
  ]
}
```

