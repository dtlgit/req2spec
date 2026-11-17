# synthetic-generic 后端契约审计报告

来源：generic.md · markdown / L3 · sha256:bf50182c31351c639c25500eb5e3666dd0ed716b9829449fb3669766e2ba7ff7

状态：代码解析结果，待完整产品的真实文档人工验收。

接口 1；字段节点（含多状态/媒体分支）6；说明为空 2；低置信度接口 1。

| 级别 | 问题 | 接口 / 字段 | 来源位置 | 说明 |
|---|---|---|---|---|
| warning | BLANK_DESCRIPTION | EP-001 / response.list[] | L13 | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / response.list[].title | L15 | Field description is empty |
| warning | GENERIC_TABLE_FALLBACK |  | L1 | Generic export parsing is low confidence and requires manual review |
| warning | LOW_CONFIDENCE_ENDPOINT | EP-001 | L1 | Endpoint requires manual source review |
| warning | MISSING_ITEMS | EP-001 / response.list | L13 | Array item schema is absent |
| warning | UNKNOWN_NULLABILITY | EP-001 | L13 | Table does not explicitly declare nullability |
| warning | UNKNOWN_NULLABILITY | EP-001 | L14 | Table does not explicitly declare nullability |
| warning | UNKNOWN_NULLABILITY | EP-001 | L15 | Table does not explicitly declare nullability |
| warning | UNKNOWN_NULLABILITY | EP-001 | L16 | Table does not explicitly declare nullability |
| warning | UNKNOWN_NULLABILITY | EP-001 | L7 | Table does not explicitly declare nullability |
| warning | UNKNOWN_TYPE | EP-001 / response.list | L13 | Schema type is missing or unsupported; no type inferred from examples |
