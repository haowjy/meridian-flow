# Flow MCP server

## Start here

- [server and authorization](../flow-mcp-server.ts)
- [bearer tokens](../token.ts)
- [route](../../../routes/api/projects/[projectId]/mcp.ts)

Flow's own tools, served over Streamable HTTP MCP to an agent Flow doesn't run itself: a
hosted `claude` CLI, or a writer's local one. Calls go straight to the composed
`toolExecutor` and the tools registered in `toolRegistry`, so an MCP edit is the same
command, Undo handle and draft/live placement as one from Flow's own loop. Don't give MCP its
own tool code or schemas.

## A token is one turn

Every document edit belongs to a real turn: `document_edits.turn_id` references `turns`,
and Undo, the writer's review and file access all resolve through the chat. So a token
names `(userId, projectId, threadId, turnId)`, never just a project. The host that runs
the turn mints the token (`app.flowMcp.tokens.mint`) for that turn and gives it to the
agent as `Authorization: Bearer`. There is no cookie path and no minting route yet: a
local CLI has no Flow turn to edit in until something creates one.

Each request checks Space membership, chat access, and that the turn still exists on that chat
with a non-terminal status, because access or the turn itself can end before the token expires.
The project in the URL must match the token's.

All MCP edits in a turn share one response id, `flowMcpResponseId(turnId)`. Undo, review
chips, and live lineage query `document_edits` and `tree_edit_receipts` by `(threadId, turnId)`,
so each model call in a hosted turn still uses its own `model_responses.id`, while
`command-recovery.ts` resolves unanswered non-loop `documentCommand` calls under
`flowMcpResponseId(turnId)`. When `_meta["claudecode/toolUseId"]` is present on `tools/call`,
the server uses it as the tool call id and returns `{ result, metadata, blockId }` under
`_meta["meridian.flow/toolResult"]`.

The signing key is derived from `MCP_TOKEN_KEY`, which also encrypts stored connection
tokens; the derivation keeps one key from serving two purposes. Rotating `MCP_TOKEN_KEY`
invalidates every outstanding Flow MCP token.

## What is served

The listed tools are the chat's Agent policy (`resolveAgentThreadTurnContext`), cut to
the flat core tools: a read-only Agent sees no `edit`, `write`, `move`, `delete` or
`undo`. `ask_user` is left out because answering it suspends the run, and a hosted CLI
can't be suspended mid-process; `spawn` isn't a core tool, so it is never listed. Calls to
tools that aren't listed fail as not found.

The tools run with the chat's current Work binding, so `work switch` changes later calls.
MCP calls record no read evidence (there are no tool-result blocks to key it to), so an
edit plans against the document as it is when the call arrives.

An image media part goes back as an MCP `image` block (its preview when it has one), and
falls back to its text placeholder when it is gone, over `INLINE_MEDIA_BYTES`, or storage
fails. Flow applies no model media limits here: the `claude` CLI (2.1.347, probed) shrinks
an oversized image to a JPEG itself, and turns a type the API refuses (SVG, TIFF, HEIC) into
a note, so neither can fail the turn. PDFs stay text placeholders: no MCP content type
reaches Anthropic as a `document` block through the CLI.

The handler is stateless: one MCP `Server` per HTTP request, and `GET`/`DELETE` answer
405 for 2025-era clients.
