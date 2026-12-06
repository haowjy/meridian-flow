# Tool contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [tool registry](../tools/core-tools.ts)
- [dispatch and results](../loop/tool-dispatch.ts)
- [permission inheritance](../loop/permissions/agent-chain.ts)
- [document output](../tools/document-text.ts)

## Registry and result boundary

A bake's declared array is what the model saw then, not what it can call now.
Held tools can be called directly even when deferred; match eligibility against
one held set. Helpers exposing deferred built-ins don't grant connections.
Wrapped calls keep the provider's name for replay and resolved name for the
writer. Remote-call timeouts belong to the MCP client to preserve remote outcomes.

Store model-facing content and typed results separately: the app reads the
result; history reads frozen content and may elide it only in projection.
Document tool failures keep the agent-edit envelope. Never expose exception
messages in writer copy or argument values in wrong-call diagnostics. Tool
correction names only tools still held and advertised.

## Facts and hints

Schemas and descriptions state facts and stay as short as they can: stronger
models use tools well without coaching. Fix a model's mistake first by widening
what the tool accepts: take the form it reached for (`functions.<name>` in
`mcp_run`; for `bash`, more of real bash's commands and options). Add a hint only
for a model's repeated observed mistake after that fails, bound to the exact serving model
(not the family) with recorded examples. Hints are live request text that never
change advertisement or acceptance; changing their bytes breaks cache warmth
without a new bake.

## Permissions

Tool grants, file grants and action policy are independent. A read cap strips
document-edit capability across the delegation chain; naming another tool can't
widen it. Direct and wrapped calls share one held access. Work actions resolve
their target before applying policy. An edit Agent's Work change lands without
approval and keeps ordinary Undo; binding to archived Work isn't an arrived edit.

Only primary chats ask the writer. Batch calls share one ask, each getting its
own answers; put results on the asking turn before continuing. Open questions
never expire, aren't settled by archive, and resolve only via a writer message
(never a child report). See [Ask](state-machines.md#ask).

## Document and cost boundaries

Share one document dialect across descriptions, reads and edits: numbers
address the response's frozen label snapshot, heading slugs address sections,
and `~id` identifies a node. Replay uses the saved dialect. Writer mentions and
explicit reads share one read renderer and media decision.

Print and record only names actually shown, by tree list and folder, not mount
spelling. Resolve a stale name to the node it meant, not today's occupant. A
cross-list move copies (keeping source and retargeting copied links); a
same-list move keeps text and link identity. Undo picks from one text/tree
history and commits as one command. A deleted node's receipt beats a moved
blocker at the same path.

Tool grants don't gate spending. Use [model-call holds](state-machines.md#model-call-hold)
for paid requests; there is no separate spawn budget. Metering must not clamp a
negative uncached remainder.

## Bash

`bash` runs just-bash over one `FlowDocumentFs` spanning every Flow mount, so
paths, names and access match document tools; don't split it with `MountableFs`
or add a sync step. Reads record each document's frontier and shown links in
call evidence (written or not), and rewrites plan against that read frontier so
concurrent writer edits merge cleanly. `stat` never loads text; a text
document's size is its derived `sizeBytes`. Staged text is keyed by document so aliased paths share one buffer. Writes refuse `EACCES`/`EROFS` in place, then flush once per
document as `toolCallId:index` (one Undo receipt each): folders/moves, then
writes, then deletes, holding deletes if anything earlier failed unless a later
step needs that path clear. Bash isn't a document command: its flushes are.

Stub commands answer missing programs (Python, Node, git, network and
browser-excluded tools) in Flow's words with exit 127 so card and model match.
`patches/just-bash@3.6.1.patch` fixes one thing in `dist/bundle/browser.js`, the
only file Flow loads: `EACCES`, `EPERM` and `EROFS` on a redirect become shell
errors instead of exceptions that drop earlier output. Drop it once upstream
ships the fix ([#2171](https://github.com/haowjy/meridian-flow/issues/2171));
an upgrade fails `pnpm install` until it is redone.

**Worker thread.** just-bash computes synchronously between file operations, so
on the shared Node server each call runs in a fresh worker
(`mini-bash-runner.ts`); `FlowTree` stays on the host and answers over
`postMessage`. The deadline and Stop `terminate()` the worker and drop what it
staged: a timed-out command returns exit 124, a stopped one `bash was stopped.`
`BashRunner` is the seam because a host that already isolates one project (a
Durable Object) can call `runMiniBash` in-process, but must then own the
deadline and Stop itself and drop the plan on either; keep `mini-bash-fs.ts`
Node-free.

## Web tools

Fetch requires a canonical URL the chat received and an independent
public-address check, keyed by durable lineage root (forks and children share
it; handoff starts a new one). Record URLs at authoritative sources (writer
admission, web results, raw MCP replies), never by scanning history. Writing a
URL to Scratch and reading it back doesn't admit it; a miss neither dials nor
echoes it. See [web wiring](../../../lib/web/.context/CONTEXT.md).
