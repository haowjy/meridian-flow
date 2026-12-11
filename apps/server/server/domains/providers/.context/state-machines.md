# Provider credential state machine

## Provider credential status

Tracks the last known acceptance state of a writer's saved API key (`provider_credentials.status`), pinned to `version`.

```mermaid
stateDiagram-v2
    [*] --> unchecked: saveApiKey / replace (version + 1)
    unchecked --> accepted: GET /v1/models 200 or model call succeeds
    unchecked --> invalid: GET /v1/models 401/403
    unchecked --> out_of_credit: mid-chat credit balance too low
    unchecked --> error: timeout / 429 / 5xx / network
    accepted --> invalid: mid-chat 401/403 (same version)
    accepted --> out_of_credit: mid-chat credit balance too low (same version)
    accepted --> accepted: Check 200
    accepted --> error: Check timeout / 429 / 5xx
    invalid --> accepted: Check 200 or model call succeeds
    invalid --> error: Check timeout / 429 / 5xx
    out_of_credit --> accepted: model call succeeds
    out_of_credit --> invalid: Check 401/403 or mid-chat 401/403
    error --> accepted: Check 200 or model call succeeds
    error --> invalid: Check 401/403 or mid-chat 401/403
    accepted --> removed: removeApiKey (soft-delete)
    invalid --> removed: removeApiKey (soft-delete)
    out_of_credit --> removed: removeApiKey (soft-delete)
    error --> removed: removeApiKey (soft-delete)
    unchecked --> removed: removeApiKey (soft-delete)
    removed --> accepted: restoreApiKey (previous status)
    removed --> invalid: restoreApiKey (previous status)
    removed --> out_of_credit: restoreApiKey (previous status)
    removed --> error: restoreApiKey (previous status)
    removed --> unchecked: restoreApiKey (previous status)
    removed --> [*]: saveApiKey (purged before fresh insert) or purgeRemoved (> 15 minutes after removal)
```

Every transition into `accepted`, `invalid`, `out_of_credit`, or `error` is conditional on `(id, version)` and `removed_at IS NULL`, so a stale check or in-flight turn from an earlier key cannot overwrite a newer key's status. `GET /v1/models` cannot see Anthropic balance, so `Check` preserves `out_of_credit` unless `/v1/models` returns `401`/`403` (`invalid`); `out_of_credit` clears when a model call succeeds on the key or the key is replaced.
