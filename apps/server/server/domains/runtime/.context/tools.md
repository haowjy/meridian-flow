# Tool contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [tool registry](../tools/core-tools.ts)
- [dispatch and results](../loop/tool-dispatch.ts)
- [permission inheritance](../loop/permissions/agent-chain.ts)
- [document output](../tools/document-text.ts)

## Registry and result boundary

A bake's declared array is what the model saw then, not what it can call
now. Held tools can be called directly even when deferred. Match eligibility
against one held set. The helpers
that expose deferred built-ins don't grant connections. A wrapped call
keeps the provider's name for replay and its resolved name for the writer.
Remote-call timeouts belong to the MCP client so the result preserves the
remote outcome.

Store model-facing content and typed results separately: the app reads the
result; history reads frozen content and may elide it only in projection.
Document tool failures keep the agent-edit envelope. Don't expose exception
messages in writer copy or argument values in wrong-call diagnostics.
Tool correction names only tools still held and advertised.

## Facts and hints

Schemas and descriptions state facts. A hint is for a model's repeated
observed mistake; try clearer facts first. Record the examples and bind the
hint to the exact serving model, not the whole family. Hints are live
request text that never changes advertisement or acceptance. Changing
their bytes can break cache warmth without a new bake.

## Permissions

Tool grants, file grants and action policy are independent. A read cap
removes the document-edit capability through the delegation chain; naming
a different tool cannot widen it. Direct and wrapped calls use the same
held access. Work actions resolve the target before applying action policy.
An edit Agent's Work change lands without an approval step and keeps its
ordinary Undo; a new binding to archived Work isn't an arrived edit.

Only primary chats ask the writer. Batch calls share one ask but each
receives the answers to its own questions. Put results on the asking turn
before continuing. An open question never expires; a writer message can
resolve it, not a child report. Archive doesn't settle it. See the
[Ask machine](state-machines.md#ask).

## Document and cost boundaries

Share one document dialect for descriptions, reads and edits. Numbers
address the response's frozen label snapshot, while a heading slug
addresses a section and a path's `~id` identifies a node. Replay uses the
saved dialect. Writer mentions and explicit reads use the same read renderer
and media decision.

A tool prints and records only the names it actually showed, by tree list
and folder, not mount spelling. Resolve a stale name to the node it meant,
not today's occupant. A cross-list move is Copy, so the source stays; copied
links target corresponding copies, and a same-list move leaves text and link
identity unchanged. Undo chooses from one text/tree history and commits as
one command, not two partial inverses. A deleted node's receipt takes
precedence over a moved blocker at the same path.

Tool grants don't gate spending. Use [model-call holds](state-machines.md#model-call-hold)
for paid model requests; there is no separate spawn budget. Metering must
not clamp a negative uncached remainder.

## Bash

`bash` runs just-bash over one `FlowDocumentFs` spanning every Flow mount, so
paths, names and access match the other document tools; don't split it with
`MountableFs` or add a sync step. Reads go through the read tool's path and
record the frontier and links shown at that read; every read lands in the
call's evidence, written or not, so a later `write` plans against what bash
showed. `stat` never loads text (`ls -l` and `find` would read every
document), so a text document's size is 0 until the call writes it. Staged
text is keyed by document, so two paths to one document (a Work's scratch
under `.meridian/scratch/` and `.meridian/works/<w>/scratch/`) share one text.
Writes stage in memory and fail at once where Flow would refuse (`EACCES`,
`EROFS`); after the command, each touched document is flushed once through
the write handler as its own model edit keyed `toolCallId:index`, so each gets
one Undo receipt and a partial failure names the file. The flush runs folders
and moves, then writes, then deletes, and keeps every delete when anything
before it failed, so `cp a b && rm a` never trashes `a` when `b` didn't save. A
removal that a later step or write needs out of the way keeps its place in the
replay instead. A rewrite plans against the frontier bash read, not the latest
one, or a writer's edit made since would be duplicated. Bash isn't a document
command: its flushes are. `patches/just-bash@*.patch`
makes a refused redirect a shell error instead of an exception that drops
the run's earlier output; keep it when upgrading.

## Web tools

Fetch requires a canonical URL the chat was given and the independent
public-address check. Key this admission by durable lineage root: forks and
children share it, handoff starts a new one. Record addresses at their
authoritative sources (writer admission, web results and raw MCP replies),
not by scanning reconstructed history. Writing a URL into Scratch and
reading it back doesn't give the chat permission to fetch it. A miss
neither dials nor echoes it. See [web wiring](../../../lib/web/.context/CONTEXT.md).
