# synthetic-swagger2 后端契约审计报告

来源：swagger.json · swagger2 / L1 · sha256:1b1c07f08a9501e69ba64c0498b1a23d24f11e835b1cf58b054e0c8e92d11d44

状态：代码解析结果，待完整产品的真实文档人工验收。

接口 1；字段节点（含多状态/媒体分支）16；说明为空 5；低置信度接口 0。

| 级别 | 问题 | 接口 / 字段 | 来源位置 | 说明 |
|---|---|---|---|---|
| warning | BLANK_DESCRIPTION | EP-001 / request[application/json:0] | #/definitions/Reservation | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / response[200:application/json:0] | #/definitions/Reservation | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / request.body:slots[] | #/definitions/Reservation/properties/slots/items | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / response.slots[] | #/definitions/Reservation/properties/slots/items | Field description is empty |
| warning | BLANK_DESCRIPTION | EP-001 / response[default:application/json:1] | #/paths/~1reservations/post/responses/default/schema | Field description is empty |
| warning | MULTIPLE_RESPONSES | EP-001 | #/paths/~1reservations/post | Primary response view is partial; all status/media variants are retained in x-responses |
