# Provider credential state machine

## Provider credential status

Tracks the last known acceptance state of a writer's saved API key (`provider_credentials.status`), pinned to `version`, across `anthropic`, `openrouter`, `openai`, and `google`.

```mermaid
stateDiagram-v2
    [*] --> unchecked: saveApiKey / replace (version + 1)
    unchecked --> accepted: key check 200 or model call succeeds
    unchecked --> invalid: key check auth rejected
    unchecked --> out_of_credit: mid-chat out of credit
    unchecked --> error: timeout / 429 / 5xx / network
    accepted --> invalid: mid-chat auth rejected (same version)
    accepted --> out_of_credit: mid-chat out of credit (same version)
    accepted --> accepted: Check 200
    accepted --> error: Check timeout / 429 / 5xx
    invalid --> accepted: Check 200 or model call succeeds
    invalid --> error: Check timeout / 429 / 5xx
    out_of_credit --> accepted: model call succeeds
    out_of_credit --> invalid: Check auth rejected or mid-chat auth rejected
    error --> accepted: Check 200 or model call succeeds
    error --> invalid: Check auth rejected or mid-chat auth rejected
    accepted --> [*]: removeApiKey
    invalid --> [*]: removeApiKey
    out_of_credit --> [*]: removeApiKey
    error --> [*]: removeApiKey
    unchecked --> [*]: removeApiKey
```

Every transition into `accepted`, `invalid`, `out_of_credit`, or `error` is conditional on `(id, version)`, so a stale check or in-flight turn from an earlier key cannot overwrite a newer key's status. Key-check endpoints cannot see account balance, so `Check` preserves `out_of_credit` unless the provider rejects the key (`invalid`); `out_of_credit` clears when a model call succeeds on the key or the key is replaced.
