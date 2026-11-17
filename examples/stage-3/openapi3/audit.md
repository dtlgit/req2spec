# synthetic-openapi3 后端契约审计报告

来源：openapi.yaml · openapi3 / L1 · sha256:7bbea81ef146bc391891c6daf2d677219399fb5808645584b945cd10b13547f5

状态：代码解析结果，待完整产品的真实文档人工验收。

接口 2；字段节点（含多状态/媒体分支）23；说明为空 7；低置信度接口 0。

| 级别 | 问题 | 接口 / 字段 | 来源位置 | 说明 |
|---|---|---|---|---|
| warning | BLANK_DESCRIPTION | EP-001 / response[200:application/json:0] | #/components/schemas/Envelope | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / response.data[] | #/components/schemas/Reward | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-002 / response[201:application/json:0] | #/components/schemas/Reward | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / response.data[].note | #/components/schemas/Reward/properties/note | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-002 / response.note | #/components/schemas/Reward/properties/note | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / response[400:application/json:1] | #/paths/~1rewards~1{id}/get/responses/400/content/application~1json/schema | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-002 / request[application/json:0] | #/paths/~1rewards~1{id}/post/requestBody/content/application~1json/schema | Field description is empty |
| warning | MULTIPLE_RESPONSES | EP-001 | #/paths/~1rewards~1{id}/get | Primary response view is partial; all status/media variants are retained in x-responses |
