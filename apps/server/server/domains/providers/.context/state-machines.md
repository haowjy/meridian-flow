# Provider credential state machine

## Provider credential status

Tracks the last known acceptance state of a writer's saved API key (`provider_credentials.status`), pinned to `version`.

```mermaid
stateDiagram-v2
    [*] --> unchecked: saveApiKey / replace (version + 1)
    unchecked --> accepted: GET /v1/models 200
    unchecked --> invalid: GET /v1/models 401/403
    unchecked --> error: timeout / 429 / 5xx / network
    accepted --> invalid: mid-chat 401/403 (same version)
    accepted --> accepted: Check 200
    accepted --> error: Check timeout / 429 / 5xx
    invalid --> accepted: Check 200
    invalid --> error: Check timeout / 429 / 5xx
    error --> accepted: Check 200
    error --> invalid: Check 401/403 or mid-chat 401/403
    accepted --> [*]: removeApiKey
    invalid --> [*]: removeApiKey
    error --> [*]: removeApiKey
    unchecked --> [*]: removeApiKey
```

Every transition into `accepted`, `invalid`, or `error` is conditional on `(id, version)`, so a stale check or in-flight turn from an earlier key cannot overwrite a newer key's status.
