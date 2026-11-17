# Reward Selection
## Flow
Display rewards, select one and submit.
## GET /rewards
### Response
| Field | Type | Required | Description |
|---|---|---|---|
| total | number | yes | Total rewards |
### Exceptions
An empty list is valid; error codes are not defined.
## POST /select
### Request
| Field | Type | Required | Description | Location |
|---|---|---|---|---|
| selected_id | number | yes | Selected reward identifier | body |
| missing_in_demo | string | yes | Must not be invented from PRD alone | body |
