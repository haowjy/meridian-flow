# Run ownership

## Start here

- [run ownership](../loop/orchestrator.ts)
- [execution](../loop/execute-loop.ts)
- [lease boundary](../adapters/drizzle-run-claim.ts)
- [call settlement](../loop/request-settlement.ts)

One cross-process session claim covers setup through completion delivery.
Prepare commits before its one-shot execution; only delivery binds turns
and receipts. A speculative attempt may not install a continuation or
child report selector. A new claimant retires the old execution before
writing its own lease. Stop can match an older segment of the same live
execution, never a newer execution in that chat.

## Persistence and accounting

Project the read model before appending events, in one transaction,
because the journal references the projected rows. The hub consumes the
journal, not the model stream. Bound delta buffering before requesting
more from the gateway. Drain model deltas before terminal state; a tool's
optional output-write failure never changes its outcome or skips cleanup.

**Failure records.** Classify at the append seam, not in the projection.
A failure ends once, at its first eligible boundary, not the latest row.
Forgetting controls history, not whether a failure ended. The transition
owner supplies the occurrence and end; the recorder has no cross-transaction
memory. Emit diagnostics only after outer commit. The journal is authoritative
and a rolled-back savepoint cannot produce a failure record.

Run model tool calls in response order, even though the executor has a
parallel API. A document command commits at its call and its result
is keyed by response and call ID. Resolve the durable command outcome
before recording any timeout, abort or throw, and before the next call.
Cancellation doesn't roll back an already-committed write. Recovery uses
the same outcome seam; [frontier ownership](document-text.md#observation-frontiers)
stays on the document side.

All paid requests take the account's hold. After waiting for it, recheck
the owned lease before dispatch; the debit is independent of the publishing
transaction and can survive lost ownership. A last response that spent into
debt may still close successfully if nothing else needs a call.

## Queue, release, and shutdown

A failed reply retires its adopted messages and can't be restarted by the
wake sweep. Retry is ordinary no-input execution, not a restoration of
inbox provenance. After preparing a Retry, hand off to execution before an
optional read can strand the heartbeating claim.

Retry replay checks the durable reservation before eligibility, including a compaction reserved before the client-ID reply exists.

Share the detached tracker for wakes, children, briefs, lease I/O and
post-commit work. Set shutdown before aborting so cleanup doesn't start
new runs; preserve paid settlement and use [recovery](recovery.md) for a
process that cannot drain.

## Shared loop and Durable Object shape

`executeLoop` runs on `runAgentLoop` from `@meridian-flow/runtime/loop`: its four seams are
next step (boundary, cancellation, request build), model call, response settlement and the tool
batch. Flow state stays in the closure; the runtime loop only orders the seams. A context overflow
and a finished reply both return `retry`, so the next step compacts or closes the turn at the
boundary. The run's `RuntimeEventSink` publishes the lease phase and ignores the other events,
because Flow settles turns through delivery; a harness runner will report through the same sink.

Every turn has a `runner_kind`, writer turns included; the column defaults to `'loop'`.
`resolveTurnRunner` picks `'claude'` for non-subagent assistant turns on Claude models when a
`SandboxHost` is configured and the writer is paid (or under non-production `FLOW_CLAUDE_HARNESS_FORCE=1`).
`executeClaudeHarness` drives `createClaudeHarnessRunner` over Flow's `SandboxHost` and calls the same
stateless persistence primitives as `executeLoop` (`publishLeasePhase`, `createDeltaJournal`,
`persistModelResponse`, `persistToolResult`, `delivery.close`). Flow MCP executes tools and returns
`_meta["meridian.flow/toolResult"]` while writing zero `turn_blocks`; the Claude sink owns all blocks
and events, buffers `tool.end` until `response.completed` persists `tool_use`, and reconciles errored
`documentCommand` tool ends without `_meta` against `commands.resolveCommand`.

A harness turn holds the `external_session_ref` it can resume from (via `--resume --fork-session`,
leaving prior sessions immutable on cancel); the finalizer writes the ref only when the turn ends
`complete` or `awaiting_answer`. Compaction always runs on `'loop'` and hands off its `'claude'`
successor turn through the single dispatch loop in `run-start.ts`. Swap preview calls
`resolveTurnRunner` and `resolveRunnerStart` (passing `turns.hasSessionBeyond`) to detect runner
switches and report `history_converted`.

`loop/` imports no `node:*` module and uses no `Buffer`, so it can move into a Durable Object;
a Biome override in `biome.json` holds that. Two operations still cross actors and need a design before that
move: [lineage cancellation](../spawn/lineage-cancellation.ts) locks several threads in one
transaction (its lock-order check lives in the Drizzle adapter, so the wiring wraps that
transaction in `asMultiThreadLocker`), and
[run sessions](../loop/run-session.ts) keep a process-wide map of active runs.
