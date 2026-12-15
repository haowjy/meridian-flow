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
   - A connected app's label never downgrades to the fallback, because only `initialize` carries
     `clientInfo`.
   - Revocation is tracked per grant `sid`, because refresh tokens mint new access tokens with the
     same `sid`; a disconnect must hold until a fresh browser sign-in creates a new grant.
   - `Bearer dev:<userId|externalId>` (and optional `FLOW_DEV_MCP_TOKEN`) is accepted only when
     `DEV_AUTH_BYPASS=1` in local development, and only on requests `devAuthAppliesToRequest`
     accepts (local Host, own Origin): a DNS-rebound page could otherwise drive the dev stack as
     any user, since a same-origin request needs no CORS preflight to send `Authorization`.

## Space addressing and external change log

- **Hosted turns** keep the pinned chat's flat core tools (`resolveAgentThreadTurnContext`, minus
  `ask_user`), with no `space` tool and no `chat` argument.
- **Account-wide callers** get a static `tools/list` (MCP `2026-07-28`) and server `instructions`
  telling the model to call `space(command: "open")` once at the start of a conversation: one
  `space` tool (`command: "list" | "open"`) plus the flat core tools with a single required `chat`
  argument injected on each schema (stripped before `toolExecutor.executeTool`, along with any
  legacy `space` key, because strict Zod schemas reject unknown keys). `serverForAccount` gates
  only on `MCP_TOOL_NAMES` (not the placeholder Agent's tool policy), passes `agentSlug: null` and
  `authorLabel: auth.clientLabel` (used for comment authorship), and `readAgentChain` returns
  `permission: "edit"` for MCP change-log threads so customizing `general` cannot break external
  MCP. Forking an MCP change log resolves a fresh default pickable Agent instead of inheriting the
  placeholder binding.
- **Per-session isolation:** `space(command: "open")` creates one primary change-log thread
  (`threads.metadata = { mcpChangeLog: { clientLabel } }`) and returns
  `{ chat: "<spacePrefix>:<cN>", space, workspace }`. `<spacePrefix>` is `spaceShortId`: the
  shortest lowercase hex prefix (4+ chars) of the Space id that no other accessible Space shares;
  `space(command: "list")` shows the same ids, so no 36-char UUID reaches the model. Every other
  Space tool requires `chat`. A Space the user joins later can share an older handle's prefix, so
  resolution tries every accessible Space matching the prefix, earliest `(createdAt, id)` first,
  and takes the first whose `cN` is a live MCP change log owned by the caller. Anything else gets
  one teaching error pointing to `space(command: "open")`, which also keeps MCP out of normal
  chats and other users' threads. `threads.ref` is never reused, so a chat restored from Trash
  gets its handle back. Threads with `turn_count = 0` stay out of chat listings until their first
  mutation (`visibleMcpChangeLogSql`), so read-only sessions leave no trace in the sidebar.
- **Live controls & `<system_update>` piggyback:** Writer write-mode controls (`POST /controls`)
  on an idle MCP thread drain immediately inside `enqueueControl`'s `withThreadLock` via
  non-blocking `runClaim.hold`, so pure reads see the new mode at once; if an external turn holds
  `runClaim`, the switch stays queued and drains in `runExternalTurn`'s `finally`. To keep the
  external client in sync with UI changes (Write mode, Work, Draft, Work goal/status, attached
  Spaces, Undo), `threads.metadata.mcpChangeLog.lastWorkspaceFingerprint` (server-private, written
  via atomic `jsonb_set`) records the last workspace fingerprint the client saw. After each Space
  tool call returns, `serverForAccount` reads `workContext.readBinding` and `notices.peek` once:
  non-`work` calls whose fingerprint changed append `renderWorkspace`, pending notices append
  `formatNotices`, wrapped in a trailing `<system_update>` text block, and the new fingerprint and
  notice consumption are persisted only after the tool returns cleanly.
- **Thread-scoped evidence:** External MCP change-log threads have no branches or compaction, so
  `createMcpFrontierLookups` reads `observation_frontiers` via `frontiersByThread` (capped at 64
  rows per room) and `forDocument` queries `thread_shown_links` directly by `(thread_id,
  document_id)`. Both pure reads and mutating calls persist `result.evidence` via
  `recordStoredResult`. Forking an MCP thread drops `metadata`, so the fork reverts to strict
  credited-block and `active_lineage` isolation.
- Pure reads (`read`, `ls`, `grep`, `work list`/`show`, `comment list`/`read`) run through
  `toolExecutor.executeTool` with a synthetic UUID `turnId` without creating a turn row.
- Mutating calls run through `delivery.runExternalTurn`, which holds `meridian:thread-run:<threadId>`
  (serializing parallel writes and keeping orphan repair off live calls), drains queued notices
  and write-mode switches under `withThreadLock` both pre-turn and post-turn (so `work write_mode`
  takes effect immediately before returning), inserts a `pending` assistant turn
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
