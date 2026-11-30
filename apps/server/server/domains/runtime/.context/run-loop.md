# Run loop

A run holds one thread claim through model calls, tool execution, and assistant
turns. `orchestrator.ts` wires the run session to `run-start.ts` and classifies
failures. `execute-loop.ts` sequences model calls, tool calls and delivery
boundaries. `request-settlement.ts` commits responses, usage and tool refusals.
[Delivery](delivery.md) decides what enters a run, [request assembly](request-assembly.md)
builds model input, and [compaction](compaction.md) shrinks history.

## Ownership boundaries

`RunTurnPort.prepare()` performs setup and returns a one-shot `execute()`; setup
commits before model execution, and the journal/hub is the event consumer, not
an orchestrator generator. `RunSession` owns the process-local abort signal,
current-turn registry, heartbeat, cancellation, and best-effort release.
`RunClaim` is the cross-process authority: short exclusive work and observable
heartbeating execution share one session claim. Only delivery binds the current
turn and receipt. Start reloads durable history on each preparation attempt; the
request loop carries its live history forward. They share request assembly,
reference updates and skill-body construction. A discarded preparation changes
neither the saved prompt bake nor the live continuation. A child run installs a
new report selector only after its reservation commits.

A new holder settles a crashed run's row (repair, then end and delete) before
inserting its own, so the crashed receipt is retired together with its turn.
Receipt mutations are guarded by thread, run, holder, and exact IDs; heartbeat
expiry alone never authorizes a paid commit. Cancellation matches any selector
bound to the live run under the lease row lock, so an old segment may stop its
current successor but an ended run cannot stop a new one.

## Persistence and accounting

Every mutation uses `persistAndAppendEvents`: read-model projection creates the
turn/block/model-response rows before journal append, satisfying the journal
foreign key, and both occur in one transaction. Tool dispatch persists typed
`tool_result` values and delegates policy to the per-turn gate. return-result
settlement remains spawn-owned.

Live deltas use one `DeltaJournal` per model request or tool call. The first
delta starts a write immediately; deltas arriving behind that write merge by
live block and commit in batches of at most 256 rows. At 256 KiB of admitted,
unjournaled data the model loop stops pulling until a commit frees capacity,
handing pressure back to the gateway's bounded buffer. Model scopes flush
before terminal handling and on every exit. Tool output is best effort: tool
settlement seals its scope, durable handler callbacks drain it first, and an
output-write failure never changes the tool or suppresses the callback.

**Failure records.** `projectAndAppendEvents` (`loop/persistence.ts`) is the one seam
every live durable event passes through inside its transaction, so it is also
where a failure is detected (`loop/failure-detection.ts`). A `turn.error`
becomes `failure.recorded` (the occurrence is the turn id, classified by
`classifyReplyFailure` from `@meridian/contracts/failures`), plus an immediate
`failure.ended { moved_on }` when a closing row already follows the turn (the
carried case), naming the first closing row after it on the active chain (`firstClosingRowAfter`),
not the latest: a reply that fails after the writer sent U then V ends `moved_on` by U. `turns.forgotten` says which content leaves the model's history and ends
nothing. A failure ends at the first boundary that follows it (a closing row, a Retry, or a
same-run continuation), and only there. `decideForgetting` owns that: its `ends` lists every
failure that ends at the boundary (the latest failed row, forgotten or kept, and the newest
failed handoff seed) with how it ends (`retried`, `forgotten`, `moved_on`). Older members of a
failed chain ended at the boundaries that followed them. The append primitive records exactly
that list (run start decides the same, and only the commit records). The recorder records what
it is given and keeps no memory of earlier ends. A failed handoff seed's Retry records `retried` in
`brief-service.ts`, because the Retry seed's `turn.created` names no seed. A usage
block records `failure.recorded` and its clear `failure.ended { resolved }`
from `setBlockedReason`, with occurrence `usage:${threadId}:${episode}`, where the
episode is the journal seq of the chat's last unblocked `run_state.changed`
record (no column holds it). The projector itself never logs.

Records go to the `recordFailure` a `LiveEventWriter` carries (required by
`PersistenceDeps`; `noFailureRecorder` is the explicit opt-out; the raw journal stays
append-only), which queues them on the
`FailureRecord` transaction participant (`threads/failure-records.ts`): own
state, forked and merged across savepoints, emitted through `recordFailure` over
`emitEvent` after the outermost commit. Within one Drizzle transaction a repeated
`(occurrenceId, phase)` emits once; across transactions uniqueness comes from the
transition decision, not from the participant. A rolled-back transition emits
nothing. Outside any transaction a record emits at once. The journal row is the durable
record; the log entry is its classified, best-effort view.

`POST /api/threads/:threadId/turns/:turnId/retry` is available only for the
latest failed assistant reply on an idle primary or subagent thread; a repeated
client ID is answered with the same execution from durable facts, and once
`prepare` returns, Retry hands the run to execution before any descriptive read
so no exit after preparation can strand a heartbeating claim.

`persistModelResponse` mints the response ID used by tool handlers. One
response's tool calls dispatch one at a time in call order (`execute-loop.ts`,
which awaits each `dispatchToolCall`), each result persisting before the next call
runs; `tools/tool-executor.ts`'s parallel `executeTools` is not what the loop uses.
A document-changing call (a registration with `documentCommand`) is a command
keyed by its response and tool-call id (`modelEditIds`); it commits at its call,
not at the end of the step, and its result block is final when stored, under the
id `modelEditIds(key).blockId`. Every exit of such a call reaches the command's
stored outcome before its block is stored and before the next call: the handler
returned (success or refusal), timeout, cancel or a throw (the executor asks
`resolveCommand`; a `never` outcome stores the runtime's "did not run" block),
and a return followed by an abort (the returned outcome is stored, no second
resolve; the run then cancels). A response with two `tool_use` parts under one id
is refused before it is stored. A call left open by a dead process is resolved
and stored by `loop/command-recovery.ts` when the turn is finalized
([recovery](recovery.md)). Cancellation has nothing to roll back.

A block whose document view the model receives has its
[observation frontier](document-text.md#observation-frontiers) recorded by the document
side: an edit's inside its command, a read's handed over once the block is stored. The
runtime's transactions write only the runtime's tables.

Summary calls use `TurnAccounting.computeAndDebit` and the shared tree budget;
handoff settlement is outside this loop. Summary calls do not consume model
iterations or the turn budget. A single run has no iteration cap of its own: it ends when
the model stops calling tools, the writer cancels, or the billing, cost and tree-budget
checks refuse the next call. The explicit gateway, repositories, retained
Agent reader, tool registry/executor, delivery, claim, credit ledger, child
coordinator, EventSink, and background tracker are required ports;
no disabled behavior is represented by an omitted dependency.

Continuation eligibility is checked before preparation or compaction; iteration
and tree-turn spend happen only when an assistant request actually dispatches.
Just before dispatch, the loop reads the exact owned lease. A lost lease or a
Stop on that lease blocks dispatch, even when its heartbeat has expired.
Settlement of an already paid response still uses its own receipt check.
Successful reply closure first asks delivery whether pending input needs another
request. No input means success can close even if the last response spent into
debt. Pending input goes through the same eligibility and split preparation as
other continuations, not a separate closure-owned preparation path.

## Queue, release, and shutdown

Run start and `wakeIfRunnable` share delivery's message-first selector. A
failed assistant acknowledges its adopted messages and is never restarted by a
release wake or periodic sweep. Explicit Retry starts a normal no-input run
whose history includes the failed turn; it does not restore inbox provenance.

One process-shared `DetachedWorkTracker` covers cleanup wakes, child completion,
handoff briefs, lease I/O, and post-commit work. Shutdown sets its flag before
aborting live work, settles paid rows, records `reason: shutdown`, acknowledges
receipts, releases claims, and suppresses new starts/wakes. The bounded runtime
drain and recovery-lane limits come from the process shutdown deadline. Nitro
dev's worker termination may leave repair to restart; production signals use
the same shutdown hook sequence.

## Contracts

- Cancellation is authorized only by the run signal or durable cancel request,
  checked before calls, after stream events, and around tool execution.
- One response's tool calls run sequentially, in the model's order; timeout and
  abort races belong to the executor. `ToolExecutor.executeTools` (parallel
  unless a registration is sequential) is not used by the loop.
- A document write is a command: an ordinary Loro merge commits, and concurrent attribution
  failure never changes acceptance.
- Production runners hold the cross-process claim through completion delivery;
  process loss therefore leaves work for [recovery](recovery.md).
