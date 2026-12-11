# Providers domain

Owns per-writer external AI provider credentials (`provider_credentials`) and active provider routing (`provider_routing`).

## Invariants

- **Single owner of routing.** Only `ProviderCredentialsService` reads and writes `provider_routing`; `PATCH /api/account/settings` never touches provider routing. Absent rows always mean `"flow"`.
- **Atomic credential + routing mutations.** Saving, replacing, or removing an API key updates `provider_credentials` and `provider_routing` in the same account-keyed transaction (`writeKeys: { accounts: [userId] }`).
- **Domain-separated encryption.** API keys seal under `deriveSubkey(MCP_TOKEN_KEY, "provider-credentials:v1")` with AAD `"provider-credential:${userId}:${provider}:${kind}"` via `shared/secret-cipher.ts`. Plaintext keys are decrypted only at model-call execution time and never returned in DTOs, logged, or persisted to `model_responses.requestParams` or `modelRequestDebug`.
- **Version-pinned status updates.** Replacing a key increments `version`. Background `/v1/models` checks and mid-chat `401`/`403` updates gate on `WHERE id = $id AND version = $version`, so a stale turn or delayed check never overwrites a newer key's status.
- **Save-first validation ("the server never says no").** `saveApiKey` always persists any non-empty trimmed key before running the free `GET /v1/models?limit=1` check; unreachable/5xx checks leave the key saved as `status = "error"` so the writer is not blocked.
