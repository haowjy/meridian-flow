# Flow MCP server

## Start here

- [server and authorization](../flow-mcp-server.ts)
- [WorkOS OAuth and PRM](../oauth.ts)
- [hosted turn tokens](../token.ts)
- [MCP route](../../../routes/mcp.ts)
- [OAuth Protected Resource Metadata routes](../../../routes/.well-known/oauth-protected-resource/mcp.ts)

Flow's own tools, served over Streamable HTTP MCP at `/mcp` to both hosted `claude` runs and
external laptop CLIs (`claude`, `codex`, `opencode`). Calls go straight to the composed
`toolExecutor` and `toolRegistry`, so an MCP edit is the same command, Undo handle, and
draft/live placement as one from Flow's own loop. Don't give MCP its own tool code or schemas.

## Two auth paths on `/mcp`

1. **Hosted turns (`Bearer fmcp1.…`):** Stateless HMAC tokens (`token.ts`) minted by the host for
   `(userId, projectId, threadId, turnId)`. Each request checks Space membership, chat access,
   and that the turn still exists on that chat with a non-terminal status so Stop cuts off a slow
   container immediately. Failure returns `401` without `resource_metadata`.
   The signing key is derived from `MCP_TOKEN_KEY`; rotating `MCP_TOKEN_KEY` invalidates every
   outstanding hosted Flow MCP token.
2. **Account-wide laptop callers (WorkOS AuthKit OAuth JWT, plus dev-only bearer token when
   `DEV_AUTH_BYPASS=1`):**
   - Missing `Authorization` or an invalid/expired JWT returns `401` with `WWW-Authenticate`
     pointing at `<MERIDIAN_APP_ORIGIN>/.well-known/oauth-protected-resource/mcp` (when
     `WORKOS_AUTHKIT_DOMAIN` is configured).
   - JWTs are verified with `jose` against `https://<WORKOS_AUTHKIT_DOMAIN>/oauth2/jwks`
     (`iss`, `aud === "<MERIDIAN_APP_ORIGIN>/mcp"`, rejecting `sub_profile === "ai_agent"`),
     mapped to a Flow user via `UserRepository.findByExternalId(payload.sub)`.
   - Account-wide callers are rate-limited under `USER_LIMITS.mcp`, gated by
     `BillingUsagePolicy.isSubscribed(userId)`, and tracked in `connected_apps` keyed by
     `(user_id, client_id)` (`"dev:<slug>"` from `initialize` `clientInfo.name`, or `"dev:local"`,
     for dev bypass tokens). `client_label` is captured from MCP `initialize` `params.clientInfo.name`
     (mapped for known apps) or OAuth `client_id` URL prefix, and later non-`initialize` calls
     never overwrite a persisted specific label back to `"Local"`. Unsubscribed accounts receive
     `403` JSON (never `401` with `resource_metadata`, which would loop OAuth clients). Revoking an
     app in **Settings → Connected apps** stamps `revoked_at`, moves `active_sids` into
     `revoked_sids`, and clears `active_sids` per `(user_id, client_id)` so multi-device grants all
     revoke on Disconnect and stay revoked even if another device reconnects. Subsequent requests
     carrying any revoked `sid` (including access tokens freshly minted via `refresh_token`) or
     lacking a `sid` (such as dev tokens) when revoked receive a `401` OAuth challenge. Only a
     fresh browser sign-in that mints a new grant `sid` not in `revoked_sids` clears `revoked_at`
     and restores access.
   - `Bearer dev:<userId|externalId>` (and optional `FLOW_DEV_MCP_TOKEN`) is accepted only when
     `DEV_AUTH_BYPASS=1` in local development, and only on requests `devAuthAppliesToRequest`
     accepts (local Host, own Origin): a DNS-rebound page could otherwise drive the dev stack as
     any user, since a same-origin request needs no CORS preflight to send `Authorization`.

## Space addressing and external change log

- **Hosted turns** keep the pinned chat's flat core tools (`resolveAgentThreadTurnContext`, minus
  `ask_user`), with no `space` tool and no `space` argument.
- **Account-wide callers** get a static `tools/list` (MCP `2026-07-28`): one `space` tool
  (`command: "list"`) plus the flat core tools with an optional `space` argument injected on each
  schema and stripped before `toolExecutor.executeTool` (strict Zod schemas reject unknown keys).
  If `space` is omitted and the writer has one non-personal Space, Flow auto-picks it; otherwise
  it returns a teaching error listing their Spaces.
- Each `(userId, projectId)` pair uses one live external change-log thread tagged with
  `threads.metadata = { mcpChangeLog: { clientLabel } }`, created lazily on first Space tool use.
  Soft-deleting that thread in Flow causes the next MCP call to create a fresh change log.
- Pure reads (`read`, `ls`, `grep`, `work list`/`show`, `comment list`/`read`) run through
  `toolExecutor.executeTool` with a synthetic UUID `turnId` without creating a turn row.
- Mutating calls run through `delivery.runExternalTurn`, which holds `meridian:thread-run:<threadId>`
  (serializing parallel writes and keeping orphan repair off live calls), drains queued notices
  and write-mode switches under `withThreadLock`, inserts a `pending` assistant turn
  (`runnerKind: "mcp"`), executes the tool, and settles `turn.created`, `tool_use` + `tool_result`
  (`responseId: null`), and `turn.completed` in an abort-independent `finally`.
- When a writer Forks an assistant-first change log, `context-builder.ts` prepends a minimal
  synthetic user frame (`[Earlier edits made via external MCP.]`) before the first non-system
  message so Anthropic accepts the conversation.

## Shared mechanics

All MCP edits in a turn share one response id, `flowMcpResponseId(turnId)`. Undo, review chips,
and live lineage query `document_edits` and `tree_edit_receipts` by `(threadId, turnId)`. When
`_meta["claudecode/toolUseId"]` is present on `tools/call`, the server uses it as the tool call
id and returns `{ result, metadata, blockId }` under `_meta["meridian.flow/toolResult"]`.

Every resolved media part goes back as a standard MCP content block (preferring its preview when
within `INLINE_MEDIA_BYTES`, else the original within `INLINE_MEDIA_BYTES`): `image` for images,
`audio` for audio, and embedded binary `resource` blobs for PDFs, video, and other media. When
media is missing, exceeds `INLINE_MEDIA_BYTES`, or fails storage resolution (`MediaResolutionError`),
it falls back to a `text` block from `describeMedia` with the specific reason; unexpected errors
rethrow.

The handler is stateless: one MCP `Server` per HTTP request, and `GET`/`DELETE` answer 405 for
2025-era clients.
