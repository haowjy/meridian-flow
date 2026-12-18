# Tool contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [tool registry](../tools/core-tools.ts)
- [dispatch and results](../loop/execution/tool-dispatch.ts)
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
`mcp_run`; for `bash`, the commands and options it reached for). Add a hint only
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
never expire (the asking run has already ended and holds no lease or process),
aren't settled by archive, and resolve only via a writer message (never a child
report). See [Ask](state-machines.md#ask).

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
for paid requests; there is no separate spawn budget because credit holds bound
spending without arbitrary caps ([Billing](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/billing.md#a-call-holds-credit-while-it-runs)).
Metering must not clamp a negative uncached remainder.

## Bash

Two tiers share one `bash` tool name; `definitionForUser` advertises the active
tier's description and `timeoutMs` cap per writer so schema and runtime agree.

**Mini-bash (free tier or no sandbox backend).** Keep one filesystem over all
mounts (no `MountableFs` or sync step) so paths and access match document tools;
prose documents are spelled with `.md` (matching the sandbox) and still answer to
their Space name (`Chapter 1`, `Chapter 1.md` and `.MD` are one file), and new writes
flush with `arrival: "program"`. Refuse writes in place with `EACCES`/`EROFS` before staging; plan writes
against the read frontier (read-only calls still emit evidence), key staged text
by document so aliased paths share one buffer, keep `stat` off text loads (use
derived `sizeBytes`), and hold trailing deletes if anything earlier failed unless
a later step needs that path clear. Bash isn't a document command: its flushes
are (see [mini-bash states](../../../lib/model-tools/.context/state-machines.md)).

Stub commands answer missing programs (Python, Node, git, network and
browser-excluded tools) in Flow's words with exit 127 so card and model match.

`patches/just-bash@3.6.2.patch` fixes one thing in `dist/bundle/browser.js`, the
only file Flow loads: `EACCES`, `EPERM` and `EROFS` on a redirect become shell
errors instead of exceptions that drop earlier output. Drop it once upstream
ships the fix ([#2171](https://github.com/haowjy/meridian-flow/issues/2171));
an upgrade fails `pnpm install` until it is redone.

**Worker isolation.** `just-bash` blocks its thread synchronously, so any host
must run it where it can be killed at the deadline or Stop and drop its plan
(`mini-bash-runner.ts` uses a fresh worker on Node). `BashRunner` is the seam: a
host that already isolates one project (a Durable Object) can call `runMiniBash`
in-process but then owns the deadline and Stop itself; keep `mini-bash-fs.ts`
Node-free for it.

**Sandbox-bash (subscribed writers with a sandbox backend).** Runs inside a
disposable per-writer Linux sandbox (`SandboxHost`, deleted after idle with a
startup orphan reaper) with Writer Distro tools baked into its container image.
Space files are pulled concurrently in ~32 MiB tar batches (gzipped for text,
uncompressed for binary-only batches) via one framed `apply` exec per batch (0
pull execs on warm calls when nothing changed in Space); if a sandbox ends
(`SandboxEndedError`) before a command produces output, the lease is
invalidated and the call retries once on a fresh sandbox.
Task tuning lives in `sandbox/task-policy.ts` (`SandboxTaskPolicy`) and
KV-cache pre-expiry wake timing lives in `loop/lifecycle/pre-expiry-wake.ts`
(`PreExpiryWakeScheduler`): commands finish synchronously when fast, or
auto-detach at `detachAfterMs` (configurable up to `maxSyncWaitMs`, or
immediately with `background: true`) and return a `taskId` managed via
`bash_task` (hidden from free-tier writers via `definitionForUser` returning
`null`). Detached tasks keep their `ChatLease` held, stream throttled updates
(`block.updated`) onto the originating `tool_result` block's `result` only
(an output tail while running, the full capped output at the end; the
model-facing `content` stays as first returned so earlier history never changes
under the prompt cache; shutdown writes a final `stopped` update), register as a
`PreExpiryWakeScheduler` contributor so check-ins share one per-thread
KV-cache-TTL-aware timer and coalesce into one `<system_update>` (skipped while
the thread is active and capped by `maxCheckInsPerTask`), and fire an immediate
completion wake unless `monitor: false` or explicitly stopped. Sync state lives
in server memory keyed by `Sandbox` handle identity (`WeakMap<Sandbox, Map<chatId, ChatSyncState>>`)
because disposable sandboxes never outlive the server process, and pull/push are
serialized per chat so concurrent or detached `bash` calls share one baseline.
The baseline is keyed by document id and remembers each file's hash. The pull
renames on disk what the Space renamed, and rewrites only bytes that changed. The
push writes each tracked file by id: a moved node is followed, a trashed one is
restored, and the node's kind is kept. Equal bytes write nothing, and the base
moves forward with every push. These rules and their reasons are in
[sandbox-bash states](../../../lib/model-tools/.context/state-machines.md#sandbox-bash-call).
Post-exec scans pass tracked paths over `stdin`, so Space docs inside ignored
folders, matched by `.flowignore`, or replaced by symlinks are never deleted.
`ino` matching turns a disk rename into a `move`. Binary uploads share the
`flush()` delete holdback with text writes.

## Web tools

Fetch requires a canonical URL the chat received and an independent
public-address check, keyed by durable lineage root (forks and children share
it; handoff starts a new one). Record URLs at authoritative sources (writer
admission, web results, raw MCP replies), never by scanning history. Writing a
URL to Scratch and reading it back doesn't admit it; a miss neither dials nor
echoes it. See [web wiring](../../../lib/web/.context/CONTEXT.md).
