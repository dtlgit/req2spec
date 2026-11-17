# GET /activities

## Request Query

| name | type | required | description |
|---|---|---|---|
| page | int | no | Page index |

## Response

| name | type | required | description |
|---|---|---|---|
| list | array | yes | Activities |
| list[].id | integer | yes | Activity identifier |
| list[].title | string | yes | |
| total | int | yes | Total matches |

## Pagination

| field | description |
|---|---|
| list | Current page |
| total | Matching count |
