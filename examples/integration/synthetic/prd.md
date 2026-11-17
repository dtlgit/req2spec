# Synthetic Rewards Example

This is an engineering sample, not a real project or human-approved golden case.

## GET /rewards

### Response

| field | type | required | description | role |
|---|---|---|---|---|
| points | number | yes | Current reward points | display |
| title | string | yes | Current reward title | display |

### Validation

The page displays the title and points from this response.
Empty states, error codes and concurrency behavior require product review.
