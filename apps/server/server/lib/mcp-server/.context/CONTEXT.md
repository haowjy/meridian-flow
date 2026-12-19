# Flow MCP server

## Start here

- [server wiring](../flow-mcp-server.ts)
- [request authorization](../auth.ts)
- [Space and chat-handle resolution](../space-handles.ts)
- [MCP tool list and overrides projection](../tool-list.ts)
- [call execution and `<system_update>`](../call-execution.ts)
- [inline media blocks](../media-blocks.ts)
- [MCP Events wake](../events/connected-app-events.ts)
- [WorkOS OAuth and PRM](../oauth.ts)
- [runner turn tokens](../token.ts)
- [MCP route](../../../routes/mcp.ts)
- [OAuth Protected Resource Metadata routes](../../../routes/.well-known/oauth-protected-resource/mcp.ts)

Flow's own tools, served over Streamable HTTP MCP at `/mcp` to both Flow runner turns (`claude`) and
connected apps (`claude`, `codex`, `opencode`, Claude.ai, ChatGPT, Cursor). Calls go straight to the composed
`toolExecutor` and `toolRegistry`, so an MCP edit is the same command, Undo handle, and
draft/live placement as one from Flow's own loop. Don't give MCP its own tool code or schemas:
declare per-tool MCP behavior beside the tool registration via `ToolRegistration.mcp`
(`domains/runtime/tools/types.ts`: `offered`, `readOnly`, `description`, `connectedAppFixedArgs`), and
let runner and connected-app surfaces project it through the shared `mcpToolList` / `resolveMcpTool` path.

## Two auth paths on `/mcp`

1. **Runner turns (`Bearer fmcp1.…`):** Stateless HMAC tokens (`token.ts`) minted by Flow for
   `(userId, projectId, threadId, turnId)`. Each request checks Space membership, chat access,
   and that the turn still exists on that chat with a non-terminal status so Stop cuts off a slow
   runner immediately. Failure returns `401` without `resource_metadata`.
   The signing key is derived from `SECRETS_SEALING_KEY`; rotating `SECRETS_SEALING_KEY` invalidates every
   outstanding runner Flow MCP token.
2. **Connected apps (WorkOS AuthKit OAuth JWT, plus dev-only bearer token when
   `DEV_AUTH_BYPASS=1`):**
   - Missing `Authorization` or an invalid/expired JWT returns `401` with `WWW-Authenticate`
     pointing at `<MERIDIAN_APP_ORIGIN>/.well-known/oauth-protected-resource/mcp` (when
     `WORKOS_AUTHKIT_DOMAIN` is configured).
   - JWTs are verified with `jose` against `https://<WORKOS_AUTHKIT_DOMAIN>/oauth2/jwks`
     (`iss`, `aud === "<MERIDIAN_APP_ORIGIN>/mcp"`, rejecting `sub_profile === "ai_agent"`),
     mapped to a Flow user via `UserRepository.findByExternalId(payload.sub)`. On a miss (first
     connect before any browser sign-in), `/mcp` creates the account through the same
     `provisionUser` as browser sign-in. The profile comes from the WorkOS API, not token claims,
     so the email that links accounts is never client-supplied. An email collision answers `409`
     `account_link_conflict` and a WorkOS outage `503`, not an OAuth challenge: re-authorizing
     can't fix either, and a challenge would send the client into a sign-in loop.
   - A connected app's label never downgrades to the fallback. A 2025 client names itself only on
     `initialize`; a 2026-07-28 client (Claude Code) sends no `initialize` and carries `clientInfo`
     in every request's `_meta["io.modelcontextprotocol/clientInfo"]`, so both are read.
   - Revocation is tracked per grant `sid`, because refresh tokens mint new access tokens with the
     same `sid`; a disconnect must hold until a fresh browser sign-in creates a new grant.
   - `Bearer dev:<userId|externalId>` (and optional `FLOW_DEV_MCP_TOKEN`) is accepted only when
     `DEV_AUTH_BYPASS=1` in local development, and only on requests `devAuthAppliesToRequest`
     accepts (local Host, own Origin): a DNS-rebound page could otherwise drive the dev stack as
     any user, since a same-origin request needs no CORS preflight to send `Authorization`.

## Space addressing and connected-app chats

- **Runner turns** keep the pinned chat's offered tools (`resolveAgentThreadTurnContext` policy
  projected through `mcpToolList`, excluding capability tools a runner turn can't wire), with no
  `space` tool and no `chat` argument. Each runner turn token carries the turn's pinned
  `workBinding` (`workId`, `draftId`), so mid-reply composer changes never redirect a running
  turn's tool calls.
- **Connected-app callers** get a static `tools/list` (MCP `2026-07-28`) projected through the same
  `mcpToolList` path (No Agent policy, honouring `definitionForUser`, `connectedAppFixedArgs`, and
  `description` overrides; `mcp.chatRefArgs` arguments also take the cross-Space chat ID form) and two static
  sentences of server `instructions` (Flow is a cowriting workspace for fiction; call `space(command:
  "open")` first, then pass `chat` on every call): one `space` tool (`command: "list" | "open"`) plus
  the offered tools with a single required `chat` argument injected on each schema (stripped before
  `toolExecutor.executeTool`, along with any legacy `space` key, because strict Zod schemas reject
  unknown keys).
- **A connected-app chat runs on the Agent it was opened with, or No Agent.** `space open` takes an
  optional `agent` (the name Flow's chat picker shows, or its slug, ignoring case) among the Agents
  the picker offers (primary, saved, available); a subagent-only or unavailable match answers why and
  lists the choices. The chat binds through `createThreadForProject`'s `agentSelection`, the path an
  in-app chat's selection uses, so the guide, skills, `spawn` roster, spawn permission chain and
  edit attribution (`agentSlug`) all read the retained binding. The open result lists the Agents a
  chat can run (`agents`) and the one this chat runs (`agent`). The client's own model runs, so the
  Agent's model and effort never apply; the guide and the app's chat header say so.
- **The Agent's tool limits hold at call time.** `tools/list` is fixed per connection (No Agent's
  policy), so a chat on a narrower Agent is offered tools it doesn't use; a call to one answers with
  that limit and the way out (`agentToolLimit`) instead of running, and is recorded as an external
  turn so the refusal appears in the transcript and the chat shows in Flow's sidebar. The refusal
  still ends with the inbox and workspace update: an Events wake tells the app to make any call on
  the chat, and the one it picks may be one the Agent refuses. This is the one place this path
  answers no: the writer chose that Agent to limit what the chat does. The guide names the withheld
  tools up front so the model rarely tries.
- **Opening again opens a new chat.** `space open` has no chat argument and always starts a fresh
  chat, so a different `agent` (or none) gives a new chat ID rather than rebinding the old chat. The
  in-app switch rebinds in place, but there the new instructions replace the system prompt; a
  client's model would keep the old guide in its context beside the new one, and the old chat ID
  stays valid for the client. An unused chat has no turns and stays out of the sidebar.
- **Per-session isolation:** `space(command: "open")` creates one primary connected-app chat
  (`threads.metadata = { mcpChangeLog: { clientLabel } }`; the key's stored name predates the
  rename, `CONNECTED_APP_METADATA_KEY`) and returns
  `{ chat: "<space slug>/cN", space, agent, agents, workspace }`. `space list` shows each
  Space's `slug`, `name` and `role`; `space open`'s `space` takes a UUID, then a slug (current or
  redirecting old slug), then an exact name, among Spaces the caller may read. Every other Space
  tool requires `chat`.
- **Slugs can be taken over; newest holder wins.** A Space's slug lives in `slugs`
  (`domains/projects` behind `SpaceSlugs`): renaming marks the old slug `current = false` (it
  redirects until another Space claims it), and deleting a Space clears `current` so its slug can
  be taken. `space open` returns `<current-slug>/c<ref>` without recording a separate handle table.
  Resolution (`findChatByHandle`) parses the model-typed handle (`parseChatHandle` in
  `@meridian/contracts/handles`: trims, forgives leading `@`, case and leading zeros; retired
  `a3f2:c14` / `chat-14` forms and UUIDs never parse), resolves the slug to whichever Space holds it
  now (current or redirecting old slug), looks up the ref in that Space, and checks that it is a
  connected-app chat this user opened and may still read (`findConnectedAppChat` + `readableChatSql`:
  Space membership, Space not deleted, chat visible, not trashed). After a takeover, an old ID
  reaches the new holder's chat (accepted: the writer sees and can undo what lands). That keeps MCP
  out of in-app chats, other users' chats and Spaces the caller lost; a chat restored from Trash
  gets its handle back. A `mcp.chatRefArgs` argument also takes `<space-slug>/<ref>` (alongside bare
  refs): one whose slug resolves to the caller's Space becomes its ref; one in another readable
  Space answers "messages and history stay in one Space", and an unknown handle answers "Thread not
  found", both without running the tool (after the Agent's tool limit is checked; the inbox still
  drains). Cross-Space messaging would be a spawn-rules change. Whenever `spaceSlugs.resolve`
  resolves a redirecting old slug (`current = false`) on a readable Space—in `space open`, a tool
  call's `chat`, or a `mcp.chatRefArgs` handle—the response adds a `<system_update>` section naming
  the current slug/chat ID so the model switches; `flow.chat.inbox` event sends append the same note
  to `summary`.
  A connected-app chat stays out of chat listings until it has a turn
  (`visibleConnectedAppChatSql`: no active leaf), so read-only sessions leave no trace in the sidebar,
  and a chat that has only received messages shows once the first one is delivered.
- **Writer changes reach the client on its next call.** Only inbox items ring a client
  ([MCP Events](#mcp-events-waking-a-connected-app)), so a write-target, Work, Draft or attached-Space change, or an Undo, rides on the next tool
  response as a `<system_update>`. `connectedApp.lastWorkspaceFingerprint` is the state the client
  last saw; it stays server-private, out of the shared thread contract. `work` calls never get the
  workspace part: a mutating one would echo the model's own change, and `list`/`show` already print
  it. A thread opened before the fingerprint existed sets its baseline silently on its next call.
  A tool that throws persists nothing, so the update comes with the next call.
- **Flow never runs a turn on a connected-app chat; its next tool call receives what waits for it.** An
  in-app `thread_message`, a writer message or a report addressed to a connected-app chat queues in its
  inbox and wakes nothing
  ([who runs a chat](../../../domains/runtime/.context/delivery.md#who-runs-a-chat)). Every connected-app
  call, read or write, ends with `delivery.deliverToClient`, which drains the inbox and Undo notices
  into connected-app turns and returns each item under its sender for the `<system_update>`. A write
  drains only after `runExternalTurn` has settled its turn, so delivered turns land after the
  call's own turn. Delivery is at most
  once: rows are acknowledged before the response reaches the client; a lost response leaves the
  delivered turn readable in the connected-app chat.
- **Write-target changes apply immediately on the thread.** Both UI target picks (`PUT /threads/:id/draft`)
  and `work write_into` update `threads.draft_id` directly, so subsequent MCP reads and writes see
  the new target immediately without draining a control queue.
- **Thread-scoped evidence:** Connected-app chats have no branches or compaction, so
  `createMcpFrontierLookups` reads `observation_frontiers` via `frontiersByThread` (capped at 64
  rows per room) and `forDocument` queries `thread_shown_links` directly by `(thread_id,
  document_id)`. Both pure reads and mutating calls persist `result.evidence` via
  `recordStoredResult`. Forking an MCP thread drops `metadata`, so the fork reverts to strict
  credited-block and `active_lineage` isolation.
- **Folder `AGENTS.md` rides in the one `<system_update>`.** A call that touches a folder (or
  attached Space) with a not-yet-shown `AGENTS.md` gets its text as one section of the single
  `<system_update>` that `toCallToolResult` builds, in this order: renamed-slug notes, workspace,
  folder instructions, inbox. Never a second `<system_update>` part. Connected-app chats count a
  file as shown when any block of the thread showed it (`frontiersByThread`); the shown IDs persist
  through the same `recordStoredResult` as the call's other evidence.
- **Hosted Claude counts only what its running session saw.** Its chats branch, and a new branch,
  a Flow compaction or a runner switch cold-starts the Claude session with earlier turns projected
  as receipts. The harness puts the session's first turn in the token (`sessionStartTurnId`: the
  first prompt turn on a cold start, the resumed turn's `claudeSessionStartTurnId` metadata on a
  resume; the session id can't say which, since `--fork-session` mints a new one every turn), and
  "already shown" is `frontiersIn` over the blocks of active conversation-path turns from there to the
  current turn (same `modelContextBlockIds` rule as `@`-references and the in-app loop). `executeRunnerCall` records only the shown instruction IDs, under the block id it
  returns in `_meta` (the harness stores the `tool_result` under that id), so hosted document reads
  stay out of the loop's frontier lookups. Claude's own internal compaction is invisible to Flow,
  and an instruction file it saw stays counted until the session restarts.
- Reads (`readOnly: true`, or a predicate that holds for the call's arguments: `read`, `ls`,
  `grep`, `work list`/`show`, `comment list`/`read`, `thread_report`, `thread_ls`,
  `thread_search`, `thread_history`, `bash_task status`/`wait`) run through
  `toolExecutor.executeTool` with a synthetic UUID `turnId` without creating a turn row.
- Mutating calls run through `delivery.runExternalTurn`, which holds a per-turn session lock
  (`meridian:mcp-turn:<turnId>`) rather than the chat's run claim so overlapping calls on one chat
  run concurrently while orphan repair stays off live calls. Under the chat lock it creates the
  `pending` assistant turn (`runnerKind: "mcp"`, pinned `(workId, draftId)`, `created_at` in
  database time) and appends `turn.created` plus `tool_use` (seq 0) at once, executes the tool with
  a transcript into that turn, and settles `tool_result` at the next free sequence plus
  `turn.completed` in an abort-independent `finally` before releasing the per-turn lock. The
  transcript's `store` takes the chat lock, serializing card writes against the report publisher and
  lineage cancellation.
- When a writer Forks an assistant-first connected-app chat, `context-builder.ts` prepends a minimal
  synthetic user frame (`[Earlier edits made via connected app.]`) before the first non-system
  message so Anthropic accepts the conversation.

## The guide in `space open`

`space open` returns two text blocks: the JSON result (`chat`, `space`, `workspace`) and the guide,
which is the Space's working instructions for the client's model. The guide is
`composeConnectedAppGuide` (`domains/runtime/loop/prompt/turn-context-assembly.ts`): the same
`assembleComposedSystemPrompt` in-app chats bake, called with `surface: "connectedApp"`, so the
Paths and Meridian Markdown sections, and the No Agent chat's own instructions once it has some
(issue #2484), reach MCP chats without a second copy.

- It lives in the tool result, not the server `instructions`: those reach every conversation with
  the connector on, Space or not, and can't know the Space.
- Everything comes from the chat's retained binding, as in-app, except the subagent list, which adds
  the Space's saved Agents (`agentCatalog.list`, spawnable and available) after the binding's own
  roster: `spawn` falls back to saved Agents by slug, and a No Agent binding has no roster.
- Agent instructions are written for Flow's runtime. When the chat runs an Agent, the guide adds a
  section naming the connected-app tools it doesn't use and the Flow tools its instructions (or
  preloaded skills) name that the app lacks, such as `ask_user`; tools the text never names go
  unmentioned to keep the guide short.
- Skills come from `resolveChatSkills`, the one answer in-app prompts, `skill` and `skills://`
  reads use: the guide carries the same preloaded skills and Skills list an in-app prompt would, and
  connected apps get `skill` (a read) and `read`/`ls` of `skills://` for that chat.
- Each open composes for its own chat, so opening a second Space returns that Space's guide.
- Runner turns (`fmcp1`) never call `space open`; their model already has Flow's system prompt.

## Connected-app chats as spawn parents

A connected-app call to `spawn` or `thread_message` is the parent turn: its external turn stands in for
the in-app turn, its id for the execution id, and the pending row for the lease in the wake fence
(`wakeRefusal` falls back to a pending `mcp` turn with that id on the sender chat, started before
the chat's own wake fence, so Trash of the connected-app chat refuses its in-flight calls). The closures come
from the same `spawnCapabilities` builder the run loop uses, so grants, roster, Work and draft
placement and lineage cancellation are the in-app rules; the caller is the chat's own binding, and
a read-only Agent caps its children to read as in-app.
Both tools have `mode` fixed to `background` (`connectedAppFixedArgs`): a foreground child would
outlast client HTTP timeouts we can't see. The report reaches the client through the inbox on a
later call, and `thread_report` reads it any time.
`spawn` and `thread_message` calls record the writer's payer on the external turn
(`adoptTurnPayer`), so a child pays exactly as an in-app child does (the writer's own key where
set, else Flow credits); other calls skip that lookup. Arguments a tool lists in
`mcp.chatRefArgs` also accept a chat ID written across Spaces (`ashen-vale/c3`); see
per-session isolation above. Runner turns get none of the capability tools (they need the runner's lease).

## MCP Events: waking a connected app

Clients that support MCP Events (`io.modelcontextprotocol/events`, SEP-3415) can be woken when
something waits in their chat's inbox. Flow advertises it both ways, the final extension key and
ChatGPT's `capabilities.events: {}`, and offers one event type, `flow.chat.inbox`, whose only
argument is the chat ID. Claude Code wakes by push, ChatGPT by webhook; Claude.ai, Desktop
chat and Cursor have no Events and get items on their next call.

- **The event is a doorbell.** Its data is the chat ID, who the item is from and a one-line
  summary, never the body: the client still receives and acknowledges items through
  `deliverToClient` on its next call, so there is one delivery path. `eventId` is the inbox row id,
  `cursor` the row's `seq`. Claude Code's model treats event data as information, not
  instructions, so the event type's description and the `space open` guide tell it to make a Flow
  call on that chat; the data says nothing to do.
- **Every ring goes through `InboxWaker`**, which calls `ClientWaker` for a connected-app chat. A
  producer never knows the receiver. The waker runs after the enqueue commits and reads what is
  still pending at that moment, so a message the client's in-flight call already drained rings
  nothing, and one it missed still rings.
- **Push (Claude Code)** is a long `events/stream` POST answered over SSE: `active` first, then
  one `event` per pending message past the stream's watermark, every frame carrying the request id
  in `_meta["io.modelcontextprotocol/subscriptionId"]` (Claude Code silently drops frames without
  it). A stream lives on one process. The waker sends `pg_notify('connected_app_inbox', threadId)`,
  and every process rings the streams it holds for that chat, including its own. Each heartbeat
  (25 s, under Fly's and Cloudflare's 60–100 s idle cutoffs; the app's own event stream uses the
  same) re-reads the inbox, so a lost notification costs at most one interval, and re-checks
  access, so a stream whose chat went away ends even when nothing rings. A new or reconnected stream (Claude
  Code reconnects with `cursor: null` after a restart) rings everything still pending. Shutdown
  ends every stream first so clients reconnect to a process that is staying up.
- **Webhook (ChatGPT)** subscriptions live in `mcp_event_subscriptions`, keyed as the spec says by
  principal (the connected app), callback URL, name and arguments; `id` is a hash of that key. A
  callback is verified with a challenge before the first subscription from that app to that URL;
  a failed one answers ChatGPT's `-32015`. Deliveries are signed per Standard Webhooks with the
  client's `whsec_` key (sealed at rest), with `webhook-id` = `eventId` (ChatGPT's rule), one
  event per POST, in `seq` order. Guarantee: each waiting message gets up to five attempts per
  subscription, stopping at the first 2xx, 410 or 413; at most one worker holds a subscription at a
  time, it sends only under a claim it still holds, and one that lost its claim writes nothing
  more. Duplicates (a lost response, a stalled worker) carry the same `webhook-id`. Each attempt is
  claimed before it is sent ([state machine](../../../domains/mcp/.context/state-machines.md#webhook-delivery)):
  one transaction locks the due row, reads the head message past the watermark `notified_seq`, and
  sets `attempt_seq`, `attempts` (counted per message), a fresh `claim_token` and
  `next_attempt_at` = now + that attempt's window (30 s, 2, 4, 8 min, then 30 s for the fifth). The
  window is both the retry delay and the claim's hold, so there is no separate lease clock. Every
  later write (removal on lost access, settling the message) names the token; a failed attempt
  writes nothing. A sixth claim on the same message (the fifth's worker died) gives it up unsent.
  A ring, a subscribe or refresh, and the `connected-app-ring` sweep (every 30 s) only make a row
  due, and never while it waits to retry a message that still waits, so a burst of rings spends
  nothing. A refresh keeps the watermark and the count but clears the token: it may carry a new
  grant or secret, so a POST in flight then is retried once. The sweep drops expired subscriptions. Grants are at most a day. Callbacks must be public https on port 443,
  the same rule as Flow's own MCP connections; local development (`DEV_AUTH_BYPASS`) also accepts
  loopback http so a receiver on the machine can be tested.
- **Access is checked before every send, in both modes**, not only at subscribe: the grant still
  holds (app not disconnected, OAuth `sid` still active) and the stored chat ID still resolves,
  through `findChatByHandle`, to the same chat the user may read. ChatGPT's contract requires the
  recheck, and the doorbell still names the sender and chat. A push stream that fails it ends with
  `terminated`; a webhook subscription that fails it is deleted. A reconnect is a new grant and
  needs a new subscription.
- Not built: `events/poll` (no target client uses it), dual signing on secret rotation (a rejected
  POST is retried with the new secret), `gap`/`terminated` webhook envelopes (ChatGPT does not
  accept them).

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
