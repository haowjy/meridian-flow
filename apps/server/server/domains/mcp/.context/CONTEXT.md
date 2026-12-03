# mcp — a writer's connections to remote MCP servers

A connection is a writer's saved address (and optional token) for a remote MCP server, at one
level: the account (`project_id` null) or one project. The shared client
(`@meridian-flow/runtime/mcp`) does the protocol; this domain owns what Flow stores and when it
asks. The tools, the prompt catalogue and the call records are the runtime's and are built on top
of this ([design](https://github.com/haowjy/meridian-flow-docs/tree/main/work/shared-mcp-design/design)).

## What is stored

- `mcp_connections`: name (letters, digits, `-`, `_`; unique among live rows of its level: add and
  Undo never refuse a name taken there, they take the next free `<name>-2`, `-3`…, and there is no cap on
  how many connections a writer has), a
  transport-tagged `spec`, the writer’s selected tool names, the current pin and whether a listing is needed, a **settings version**, soft delete, and the status
  columns ([state machine](state-machines.md)). Removal is soft so Undo brings back the selection, the pin and the token. A sweep on the recovery scheduler (`mcp-removed-purge`) deletes a connection removed
  more than 30 days ago, with its pins and token; its `mcp_calls` rows stay with their chats.
- `mcp_pins`: insert-only (a trigger, as for `prompt_bakes`); a re-pin is a new row. A thread's
  bake will hold pin ids, so a pin's bytes never change.
- `mcp_connection_tokens`: keyed on (connection, account), AES-256-GCM under `MCP_TOKEN_KEY`
  (`domain/token-cipher.ts`). The ciphertext is bound to its connection and account. A token is
  never sent to the app (the list says "set" or "not set") and never logged. A 401 is worded from what was sent (`signInReason` in `domain/connection-checks.ts`): no token, a refused token, or a token that could not be opened; the app offers Add a token or Update the token from `tokenSet`. A key that no longer
  opens a token makes the connection `needs_sign_in` with its own reason, not an error. Losing
  the key means every writer enters their tokens again.
- `mcp_calls`: one row per connection call (thread, turn, model response, tool call, sequence,
  connection, pin, tool, arguments as sent, outcome, reply reference, sent and finished times).
  Plain ids, so a row outlives its connection; the chat's delete takes the rows.

## Rules a wrong edit breaks

- **One resolution.** `resolveByName` (and `service.resolve`) is the only place the account's and
  the project's connections are put in order and shadowed: the project's connection wins a name,
  the account's is listed as shadowed. The settings list and the prompt bake both read it.
- **The session key is account + connection + settings version** (`lib/mcp-client.ts`
  `sessionKey`). An edit of the address or the token bumps the version, so every server process
  stops using the old session at once; the process that handled the edit also closes it. The
  one process-wide client lives in `lib/`, over Flow's `fetch` on the public-address dispatcher
  (https, port 443, no redirects, HTTP/1.1 only through `lib/outbound-http1.ts`, which every outbound request shares; `addressRefusal` in `lib/mcp-client.ts` is the one rule for the address, applied by the shared `publicFetch` (`lib/public-address-dispatcher.ts`, the only way the server fetches an address a writer supplied; it follows a redirect only for a GET or HEAD with no body and no header beyond `accept`, `accept-language` and `user-agent`, so a token never reaches the origin a redirect names) to each request and by the service at add and edit, so an address Flow will never contact is refused on the screen at once, not saved; its scheme and port part is `mcpAddressProblem` in `@meridian/contracts/mcp`, which the app also applies before it sends an add or edit; a redirect is refused with a reason of its own: undici's HTTP/2 path leaves an orphan stream after an aborted request, whose idle close throws an uncaught `UND_ERR_INFO`, nodejs/undici#6143). Domains never import `lib/`, so the service takes the client
  and the key function as dependencies. Flow chooses the 60-second call deadline; the
  runtime enforces it and aborts the request. The dispatcher limits socket setup only.
- **Selection and pin have different owners.** The writer chooses tool names, and a chooser save
  keeps that choice even if the settings changed while it was saving. Any listed tool can be
  pinned and called. An address edit clears the pin, not the selection: the old pin describes
  what the old address listed, so the connection is absent from new chats until the new address
  lists matching tools. A stale or failed reachability check alone never hides a pin. On the first
  successful listing for the edited settings, pin the available subset and stop recovering,
  even if none matched. A chat that already holds a pin keeps its snapshot.
  See [the recovery states](state-machines.md#tool-selection-and-pin).
- **Starting a chat never waits for a check**, and a check runs no tool.

## The tools and the bake

`mcp_describe`, `mcp_call` and `mcp_run` are three fixed tools (`source: "mcp"`, in `TOOL_CATALOG`); a chat's
connections are prompt text, not tool definitions. New prompt bakes omit `mcp_run`
when the chat has no connection pins.

- **A thread's pins live in its prompt bake.** `prompt_bakes.baked_connections` holds, for each
  connection, the name the thread knows it by, the connection id and the pin id. It is in the bake's content hash, so a changed pin makes a new bake. The
  catalogue is one section of the composed system prompt: `connectionCatalogue`
  (`domain/connection-bake.ts`) builds it into the bake, and
  `assembleComposedSystemPrompt` (`domains/runtime/loop/composed-system-prompt.ts`) splices it
  in between the named subagents and the document dialect. It is written,
  and `baked_connections` filled, only when the thread's tool policy includes `mcp_call`: an Agent
  that denies it never reads the writer's connections or their descriptions.
- **Which bake reads what.** A new chat, a handoff that does not reuse its source's bake, and every
  prompt epoch read the connections now, the project's over the account's (`resolveByName`). A
  subagent takes its parent's bake in effect, at each prompt it writes (first turn and each
  epoch), so a connection added since is not offered to it. A fork inherits a current bake. No
  network call is made while a bake is composed or saved; saving a prompt starts the checks its
  connections are due (`saved`), in the background, after the transaction that saved it commits
  (`afterCommit`), so a rolled-back bake starts none.
- **Switched-on connections.** Every connection with a pin is included, regardless of its last status. Held pins keep the catalogue stable across status changes; deleted connections and missing pins are dropped. Call failures give the reason and say if the call may have run; a 401 instead says the connection needs the writer to sign in again in Connections.
- **`callConnectionTool`** (`domain/connection-tools.ts`) is the one function that calls a
  connection's tool, and each call of an `mcp_run` script goes through it too. It reads the pin through the bake, writes
  the `mcp_calls` row on the plain `db` (never the ambient transaction) before the client is
  called, completes it after, keeps the full reply in the chat's storage prefix
  (`chat-media/<thread>/mcp/`, which the Work purge clears), and feeds the connection's status
  (`checks.recordCall`). Nothing that calls a connection may run inside a longer transaction: the
  row must be committed the moment the call leaves. Once the client has answered, nothing throws
  before the outcome reaches the model, or it would repeat a call that ran: keeping the reply
  (and each picture) is best-effort (a failed store is noted on the row as `reply_ref`
  `{notKept}`, the picture is left out and said so), and completing the row and feeding the status
  warn (`McpCallAfterAnswerFailed`) and carry on.
- **Results.** Each outcome has its own code (`mcp_tool_error`, `mcp_rejected`, `mcp_too_large`,
  `mcp_unreachable`, `mcp_unauthorized`, `mcp_aborted`, `mcp_unknown_tool`,
  `mcp_connection_removed`); the typed result (`@meridian/contracts/mcp`) names connection, tool,
  outcome, the arguments sent, the record id and the reply the model read. A reply is cut at 24,000
  characters with a line saying so. A tool's own error or a rejection is followed by the tool's
  schema. Pictures are stored in the chat's prefix and travel as stored media parts. An id the
  thread does not hold, and a connection removed since, are made without calling the client.
- **Restart.** The request-time stub for a connection call with no stored result opens with
  `CALLS_RAN`, the text a failed script's list opens with too, and lists its records: each
  call as the id `mcp_call` takes (`<connection>/<tool>`, the name from the thread's bake), what
  was sent, and how it ended with the kept reply read back from the chat's storage (cut as a
  failed script's list cuts it, by the same line builder in `domain/call-list.ts`, and capped the
  same way). A reply not kept, or one that cannot be read, says so on its line; an end not
  recorded says it may have run. It is never sent again.
- **`mcp_run`** (`domain/script-run.ts`) runs the model's JavaScript on the one QuickJS runner made
  in `createAppServices` and closed at shutdown; it throws at creation when the bundle lost the
  runner's worker or `.wasm`, so `pnpm smoke:prod-boot` proves the build (Nitro `traceDeps` holds
  all of `@meridian-flow/runtime` external for it). A script's `call(id, args)` is `callConnectionTool`
  with `sequence` counting up from 0, so records, rules and outcomes are `mcp_call`'s. On the MCP
  side: 8 calls in flight a script, 2 scripts an account (a third waits; the limiter lives in this
  process), 2 MB a reply and 8 MB a script into the script, media left out and said so in the
  value. Code goes through `script-code.ts` first (fences off, types stripped in place by Node's
  `stripTypeScriptTypes`, so an error's line is the line the model wrote). The result text is the
  value, the calls, the logs; a script that did not return also lists each call's arguments and
  reply and states that those calls ran and are not undone; a call
  refused before it was sent is listed apart, as not run. Each call is
  journaled as `tool.connection_call` (sent, then finished) for the chat's live rows; the final
  typed result (`McpRunResult`) lists every call. Limits are `SCRIPT_LIMITS`, which the tool
  description reads.
- **Deferred built-ins.** `mcp_describe` and `mcp_call` resolve held deferred tool
  names in the runtime before they look at connections. `mcp_describe` returns
  the definitions it finds and names any misses; the result fails only if it
  found nothing. Refusals list held deferred tools and the connection tool IDs
  the helper can access. `mcp_call` dispatches the same built-in as a direct call,
  without connection records. `mcp_run` only calls connection tools: its script calls can
  overlap and have connection receipts, unlike normal built-in dispatch.
- **After a compaction** each connection describe emits `McpDescribeAfterCompaction` (source
  `mcp.describe`, `responseId`, `names`, `ms`). The round trip it adds is the model response that
  issued it, so `model_responses.latency_ms` on `responseId` gives the time to sum (owner question
  12 waits on this number).
