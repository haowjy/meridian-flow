# Tools, permissions, and cost

This context covers runtime registration/execution, per-turn access policy, and
metering. Spawn and history details live in [spawn](spawn.md) and [history
tools](history-tools.md).

## Registry and result boundary

`ToolRegistry` is a name-keyed map; duplicate names fail. Registrations provide
the published Zod input, execution handler, capability, timeout/sequential
flags, advertisement, typed-result renderer, and history classification.
Composition supplies every core handler; schema-only stubs are not advertised.
A held registration with `advertise: false` that is absent from the tool list is
deferred, not disabled. The bake names it beside the connection catalogue. The
model calls it directly by name; it can inspect the schema through `mcp_describe`
if held, and an argument error includes the schema even without `mcp_describe`.
`save_agents` is deferred. `return_result` is kept out of the base list but
advertised explicitly to subagents that hold it.

Dispatch returns both `content` (what the model saw: text parts, and media parts
once a tool produces them) and typed `result` (including errors). A registration's
`renderResult` returns the parts; a tool with no renderer gets its JSON as one text
part (`tools/tool-content.ts`). `content` is frozen when the block is stored and
nothing rewrites it (compaction's elisions replace it in the projected request only); history and compaction read it as
text (`toolContentText`: a media part reads as its name, type and size), while the
app reads `result` and never `content`. Refusals bypass custom
renderers and retain details on the typed result. Executor-owned timeout/abort/
throw failures use a registration formatter when one exists. Document handlers
keep the typed `meridian.agent-edit.v1` envelope for these failures.

Tools are grouped by owner: core `read`/`write`/`work` and listing/`grep`,
spawn/history tools, the `skill` adapter for retained `skills://` files, and `mcp_describe`
`mcp_call` and `mcp_run` (`source: "mcp"`, no `timeoutMs`; `mcp_run` is `sequential`: the handler's limit goes to the client, so a slow
server is its own outcome and never `tool_timeout`; see the [mcp domain](../../mcp/.context/CONTEXT.md)).
A model's call to a connection's tool by the tool's own name is refused with a fact line (`ownNameRefusal`).
At the loop's tool policy gate, the model receives the `reason` verbatim. The settled result
also carries a structured `refusal` for the writer's localized copy.
A missing or unheld tool teaches a known alias when its target is advertised,
then lists the tool names in the actual request. Schema errors keep the issue
list and name the canonical fields. `tool.wrong_call` records the serving
model and provider, tool name, error kind, and top-level argument keys with
identifier syntax only. It records no argument values, parser output or prose.
`ConnectionsPort.callsRan` is the one "these calls ran and are not undone" text: a failed `mcp_run`'s call list and the restart stub of an unfinished connection call both open with it.
The model's skill path is read-only; `write` and `grep` refuse it. The
canonical tool schemas live in runtime and their handlers are bound from
`lib/model-tools`.

## Facts and hints

A tool description and its parameters state facts. A hint is a short, named
reminder for a repeated mistake observed on a model. The catalogue
(`loop/prompt-hint-catalog.ts`) owns the text, placement and order. No models have
hints by default. At request time, `loop/model-hints.ts` appends one `Hints:` block
to the system prompt or to the description of each advertised tool that has an
assigned hint. This includes the live `skill` tool only after advertisement. Hints
never change which tools are advertised or what their schemas accept. Neither
the bake nor stored history carries hint assignments.

Hint evidence comes from normal use and testing, not dedicated probes. When a model
repeats the same mistake there, keep the examples (thread, model and serving route).
Try clearer facts first if the model lacks information. Then add or reuse a catalogue
entry and put its name, evidence link and date on that exact serving model row
([gateway configuration](../../../lib/gateway/.context/CONTEXT.md)). Keep the hint if
later use shows the mistake gone without new ones.

A model switch or hint deploy changes the next request without rebaking. A
deploy that changes rendered hints costs one cold prefix per affected open chat.

## Permissions

Three checks are independent: the agent must have the tool, the file policy must
allow the target, and the action policy must allow the operation.

- `projectToolPolicy` computes the per-turn tool set from the catalog, explicit
  allow-list and denials, adding `return_result` unless explicitly denied and dropping
  `ask_user` for a subagent (a turn also drops `skill` when the binding names no skills).
  Unknown names never grant or deny a tool. Child tools must be a subset of the parent.
  The chain's current read cap removes `write` and, with it, `save_agents` from dispatch.
- Agent `permission` (`read` or `edit`) is monotone through the delegation
  chain and feeds file-policy per call. A read chain cannot write any file.
- `actionPolicy` gates non-file actions. Work changes are denied to read chains;
  list/show run. An edit Agent can switch its chat's Work and queue its chat's
  write mode for the next reply.
  An action-policy refusal is `permission_denied` with reason `action_denied`.

Advertisement and the per-turn gate use this policy. Dispatch and direct
executor calls do not silently reapply it; callers must choose the policy seam.
`ask_user` creates a durable question for a primary chat and ends that execution.
One call carries one or more questions (`askUserInputSchema`), each with two or more options and an optional
`recommended: true` on each option. A call's questions are one ask row: the writer answers the set with one
submission, and the tool result is `{answers: [{question, answer, free_text?, skipped?}]}`,
one entry per question in order (flags and extra keys appear only when true), each echoing
its question text. A second `ask_user` call in the same provider batch adds its questions
to the batch's one ask (`AskService.request` appends to the pending ask of the asking
turn; `asks.tool_calls` records each call and how many questions it added). The writer
answers all of them in one submission, and each call gets the answers to its own questions
as its tool result. The answers' tool results are written onto the asking turn before an
internal continuation starts through ordinary request assembly. The tool and the Mars
capability share one name. Subagents never get `ask_user`
(`projectToolPolicy`): a child can finish with `return_result` unless the file or spawn denies it.

An open ask never expires. A structured answer, an ordinary chat message, Stop or
thread deletion can close it. Archive leaves the ask alone. When a writer message
closes an ask, the ask resolves as `replied` and each call gets a result saying that
the writer sent a message instead. The message wakes the chat in inbox order. A report
from a subagent waits behind an open ask and cannot close it. A late answer's
continuation pays for a cold cache.

A tool asks through its handler's `request` capability (`RequestToolHandlerContext`):
`AskService.request` opens the question it names and returns the deferred disposition, which
settles the execution. Every `ask_user` call in a batch returns the same ask id, and the
batch ends once (`reduceToolBatch`). The app maps `thread_stopped`,
`tool_timeout`, `tool_arguments_parse` (arguments that were not JSON, read like a schema
failure) and an action-policy `permission_denied` to its own localized sentence
on the failed row. A caught exception, in the executor or a handler's own catch,
carries `TOOL_EXCEPTION_CODE` (`tool_exception`), and the app shows generic copy for
it, never its message: the message can carry SQL or internal ids. Every other
failure, including a deliberate refusal without its own code (`tool_error`), shows
its message.

The `work` handler resolves every command's target first (`resolveWorkCommand`), so an
unknown handle answers before policy, then applies the action policy:
`allow` or `deny`. There is no writer-approval step: an `edit` agent's Work change lands, and
the writer undoes it from its receipt. A deleted Work restores for 30 days from its receipt.
Switching a chat into an archived Work is still blocked. It is a new binding,
not an arrived change to a Work the chat already holds.

## Document and cost boundaries

`read` is non-mutating; `write`'s text commands mutate through agent-edit (`move` and
`delete` are host commands, below), and every result renders through it. Source
text for copy/insert/replace is read as nodes and never passes through model
text. File destinations and grants come from file-policy, and all document
results use the typed agent-edit contract. `ls`, `grep`, and `work` return
contract-shaped values with model-facing renderers that omit internal IDs and
add detail only for explicit `verbose` requests. A Work has no write mode of its
own: the chat's mode is in its work context.

Document inverse commands use `write undo` and `write revert`; there is no `redo`
command — to redo an edit, the model writes it again. Model-only
handles select edits, and the command is all-or-nothing. The tree commands
(`write move`, `delete`, `restore`, and `create` of a folder) are host commands
(`lib/model-tools/tree-commands.ts`, the core in `domains/context/tree-commands/tree-commands.ts`).
Each call is one document command (`commands`, `collab/.context/model-edits.md`) with
its records admitted at the call; nothing waits for the reply's save, and a failed reply leaves
what its calls did. A path resolves through the
names the model was shown: `ls` and every tree result record, per chat, which name meant
which node (host-only evidence, `observation_frontiers` room `tree`, never shown to the
model), so a stale path reaches the node the model meant, wherever it is now (the call says in
`concurrent` what others did to it), and a call's end that is already true is `already`.
A name shown in the other view and reused in this one names nothing. Every tool that prints a path
records exactly the names it printed, from the nodes that produced them (`printedDelta`), and
a name shown in the other view still means its node in this one. The call keeps a receipt
(`tree_edit_receipts` and one row per node it changed, `collab/.context/reversal.md`); `undo`
and `revert` choose from the node's one history across text and tree edits, and a call
that takes both back is one command, so a refusal of its text half takes the tree half back
with it. A command that refuses stores nothing (the effect's savepoint rolls back, and
`SourceTree.run` drops what `make` wrote). In a draft-mode chat the
records are the Work's draft's and live is untouched until the user applies them; Scratch
and upload content stays live while its placement can be drafted
(`collab/.context/press.md`). Skills retain Mars
filenames while `skills://` exposes the document codec's names.

Command details the model sees:

- Block `replace` with empty content refuses and points to `remove`, because
  the codec parses `""`, `"\n"` and `" "` alike into one empty paragraph;
  `replace(find, content="")` still deletes text.
- Block copy (`from` on `insert` or `replace`) copies ProseMirror nodes and
  positions with `after`/`before` or `in`/`#fragment`, never `find`; copies are
  AI-marked and leave comments, authorship and hashes behind. Document copy
  keeps the source's type; a binary copy duplicates its storage object live,
  with no write handle, and refuses an existing destination.
- `move`: a `path` that names an existing folder (always, for a document; for a folder, one that is not the folder moved) is the folder the node goes into under its own name; any other `path` is where the node itself ends up, name included, and the same `path` with `position` is a reorder. `position.sibling` is looked up by name in the destination folder. Moves into a folder deleted since are made and the folder stands (`kept:`). A source in the other list (a project's files and `~/` are two) is copied instead and stays where it is: the writer's Copy (`port.copy`, `lib/model-tools/tree-copy-across.ts`), with `path` read by the same rule (`movesInto`; a copy that lands at `path` is copied into its parent and renamed), one answer for the call with `copied to …; the original is still at …` per copy, and one `create` receipt for the call, holding every copy and the folders made to reach its destination, so one `undo` takes them away; the answer's handle is the copy's, so `revert` of it takes back only the copy. A Draft-mode chat's copy into a drafted source lands in the Work's draft, with a draft create receipt for Undo. A source in the destination's list moves in the same call. A move or rename of a node in Trash restores it (replay rule 9); a move that would put a folder inside itself, or of a node deleted for good, is a success that made nothing and says `left out` (`would_loop`, `purged`); a path with `/` in a name is tried as the name with `∕` where the split path names nothing.
- When a deleted document and a moved one both left a path, `undo` on that path
  picks the deleted one, so moving a blocker aside never makes `undo` pick the
  blocker.
- A server-side read of a writer's @-mention calls the same read and renderer
  as the `read` handler instead of building tool arguments. That includes a binary file: one
  decision (`lib/model-tools/binary-read.ts`) gives the model the file as media, its extracted
  text, or a description, for an @-mention and a `read` alike. The reader asks for the thread's
  model lazily (`lazyThreadModel`), only when the file turns out to be binary.

Tool policy does not gate model-call cost. The [model-call service](state-machines.md#model-call-hold)
holds credits before dispatch and charges reported usage after each call. Spawning
does not keep a separate tree budget. `Usage` is the shared runtime DTO; pricing
rejects a negative uncached remainder rather than clamping it.


## Web tools

`web_search` and `web_fetch` are available to read and edit Agents. The tool set
still freezes with the prompt bake. An existing chat gains the tools when it
refreshes the bake.

A fetch can only dial a canonical URL the chat was given. The set is keyed by
the durable thread root, so subagents and forks share it, and a handoff starts
a new set. A writer admission records its text in the admission transaction;
search hits, links and images in successful web reads, and raw MCP replies
record addresses at their own source. These sources all use WHATWG URL
serialization for the lookup key: bare origins gain a slash, Unicode in paths
is percent-encoded, and fragments are dropped. Only HTTP and HTTPS URLs without
credentials, whitespace, backslashes or control characters are accepted. In
text, quotes and CJK punctuation end the URL, and trailing sentence punctuation
and unmatched closing brackets are removed. No code rebuilds the set from what
the model saw. In particular an address written to Scratch and read back through
`read` still isn't given. A miss returns `not_given` without repeating the
address or dialing it. The public-address check remains independent.

[Web wiring](../../../lib/web/.context/CONTEXT.md) covers providers, credits,
snapshots and media.
