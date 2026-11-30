# Tools, permissions, and cost

This context covers runtime registration/execution, per-turn access policy, and
metering. Spawn and history details live in [spawn](spawn.md) and [history
tools](history-tools.md).

## Registry and result boundary

`ToolRegistry` is a name-keyed map; duplicate names fail. Registrations provide
the published Zod input, execution handler, capability, timeout/sequential
flags, advertisement, typed-result renderer, and history classification.
Composition supplies every core handler; schema-only stubs are not advertised.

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
`ConnectionsPort.callsRan` is the one "these calls ran and are not undone" text: a failed `mcp_run`'s call list and the restart stub of an unfinished connection call both open with it.
The model's skill path is read-only; `write` and `grep` refuse it. The
canonical tool schemas live in runtime and their handlers are bound from
`lib/model-tools`.

## Facts and hints

A tool description states facts: what the tool does, its parameters and formats. Coaching about how
to behave goes in the registration's `hints`, and a system-prompt section's coaching beside its facts
in `loop/composed-system-prompt.ts`; a stored system update's coaching is in `SYSTEM_UPDATE_HINTS`
(`loop/system-update.ts`), keyed by its metadata section. Results, refusals and invalid-argument text get no hints and stay facts.
The bake stores both: each baked tool carries its `hints`, and `composed_system_hints` holds the
system prompt's hint lines, left out with the section they belong to. A request only chooses whether to append
them (`loop/model-hints.ts`), under a `Hints:` heading, when the resolved model has `toolHints` in
`model-data.json` (`toolHintsOn`, off by default). A mid-thread model change switches hints on or off at the next request with no rebake,
and a deploy never changes the hints of a baked tool or system-prompt section. Two paths read hints live, on purpose: stored system updates (`SYSTEM_UPDATE_HINTS`) and the `skill` tool that `withInvokedSkillTool` adds to a bake that lacks it. A deploy that edits one of those changes the request for existing hints-on threads and loses their prompt cache after the system prompt.
Parameter `.describe()` text is facts too; its coaching moves to the tool's hints.
Hints are off for some models, so the facts carry what a model needs to behave right unprompted: where it first meets a block hash, `~id`, Work handle, thread id or context URI, the text says these address things for tools and the writer sees names and text. The "don't show them" coaching stays in the hints.

## Permissions

Three checks are independent: the agent must have the tool, the file policy must
allow the target, and the action policy must allow the operation.

- `projectToolPolicy` computes the per-turn tool set from the catalog, explicit
  allow-list and denials, adding `return_result` and dropping `ask_user` for a
  subagent (a turn also drops `skill` when the binding names no skills).
  Unknown allow-list names refuse; unknown deny-list names deny nothing. Child
  tools must be a subset of the parent.
- Agent `permission` (`read` or `edit`) is monotone through the delegation
  chain and feeds file-policy per call. A read chain cannot write files except
  its own scratch where the file-policy contract allows it.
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
(`projectToolPolicy`): a child finishes with `return_result`
(`SUBAGENT_GUIDANCE`); the hints for a model that has them turned on say to make
reasonable calls or report what is missing. The parent's own `spawn` hints say it can
carry on itself, send the child what it needs, or ask the writer.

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
- `move`: a `path` that names an existing folder (always, for a document; for a folder, one that is not the folder moved) is the folder the node goes into under its own name; any other `path` is where the node itself ends up, name included, and the same `path` with `position` is a reorder. `position.sibling` is looked up by name in the destination folder. Moves into a folder deleted since are made and the folder stands (`kept:`). A source in the other list (a project's files and `user://` are two) is copied instead and stays where it is: the writer's Copy (`port.copy`, `lib/model-tools/tree-copy-across.ts`), with `path` read by the same rule (`movesInto`; a copy that lands at `path` is copied into its parent and renamed), one answer for the call with `copied to …; the original is still at …` per copy, and one `create` receipt for the call, holding every copy and the folders made to reach its destination, so one `undo` takes them away; the answer's handle is the copy's, so `revert` of it takes back only the copy. A Draft-mode chat's copy into a drafted source lands in the Work's draft, with a draft create receipt for Undo. A source in the destination's list moves in the same call. A move or rename of a node in Trash restores it (replay rule 9); a move that would put a folder inside itself, or of a node deleted for good, is a success that made nothing and says `left out` (`would_loop`, `purged`); a path with `/` in a name is tried as the name with `∕` where the split path names nothing.
- When a deleted document and a moved one both left a path, `undo` on that path
  picks the deleted one, so moving a blocker aside never makes `undo` pick the
  blocker.
- A server-side read of a writer's @-mention calls the same read and renderer
  as the `read` handler instead of building tool arguments. That includes a binary file: one
  decision (`lib/model-tools/binary-read.ts`) gives the model the file as media, its extracted
  text, or a description, for an @-mention and a `read` alike. The reader asks for the thread's
  model lazily (`lazyThreadModel`), only when the file turns out to be binary.

Tool policy does not gate model-call cost. `turn-accounting.ts` uses
`BillingUsagePolicy` (`canContinueModelCall`, `debit`) and `TreeBudget`; `costing/`
resolves token rates and applies the
margin billing owns (passed in as `margin`) before ledger debit. `Usage` is the shared runtime DTO,
and pricing rejects a negative uncached remainder rather than clamping it.
