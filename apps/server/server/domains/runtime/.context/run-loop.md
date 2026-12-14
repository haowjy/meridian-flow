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
A failure has one current end—its first eligible boundary, not the latest row.
If a hand-back removes that boundary, the failure reopens and can end again at
a later boundary.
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

All Flow-credit paid requests take the account's hold. After waiting for it, recheck
the owned lease before dispatch; the debit is independent of the publishing
transaction and can survive lost ownership. A last response that spent into
debt may still close successfully if nothing else needs a call. BYO Anthropic
API-key (`byo_loop`) calls and Flow-sponsored compaction on BYO threads skip
turn-start credit admission and model-call holds, recording `millicredits: "0"`
with estimated list price in `costUsd` (`pricingSnapshot.billing = "byo"` or
`"flow_sponsored"`).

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

Loop step transitions and runner-session rules live in
[runtime state machines](state-machines.md#agent-loop-step). The run's
`RuntimeEventSink` publishes only the lease phase, because Flow settles turns
through delivery.

Runner choice (`'loop'` or `'claude'`) is decided once at turn reservation in
`delivery-service.ts` via `resolveTurnRunner` (which respects `byo_loop` even
when non-production `FLOW_CLAUDE_HARNESS_FORCE=1` is set). Every turn runs on
`'loop'` except non-subagent assistant turns on `flow_loop` when a `SandboxHost`
is configured and `FLOW_CLAUDE_HARNESS_FORCE=1` is set. Funding and credential
routing (`TurnPayer`: `flow_loop` or `byo_loop`, plus any pinned `anthropicByo`)
are resolved once at writer message adoption via `adoptTurnPayer` in
`run-start.ts` (and once at handoff start via `resolveHandoffPayerFunding` in
`handoff/brief-request.ts`) and persisted on the owning turn record
(`turn.metadata.payer`). Every piece of work started on behalf of that request —
tool continuations, automatic compaction, compaction retries, delivery
successors, ask-resumed turns, and Anthropic subagents (from the parent turn
record) — reads its payer from the owning/parent turn record via
`readTurnPayer` / `deriveTurnPayerForModel` and never re-queries the live
account route, so pause, replace, or remove apply from the next writer request.
Non-Anthropic children keep their own Flow funding. When a writer selects their
own Anthropic API key (`provider_routing.route = 'api_key'`) and has an active
Flow `subscription` credit lot (`ProviderCredentialsService.readActiveRoute`),
Anthropic primary and subagent turns run on `byo_loop` (pinning the credential
slot by `credentialId` and decrypting its current key at exec time onto a shallow
copy of the request, never mutating `built.request` or logging to
`modelRequestDebug`, and partitioning prefix-cache state by
`byo:<credentialId>:v<version>`): replacing the key mid-turn continues on the
new key without killing the reply, pausing or losing a subscription mid-turn
finishes on the pinned key (next writer request routes to `flow_loop`), and
removing the key mid-turn deletes it so the next model call closes with
`byo_unavailable` without marking status invalid. Compaction and handoff briefs on those threads use `flow_sponsored`
non-Anthropic cheap-model summarization (enforced at `modelCall` regardless of
`COMPACTION_SUMMARIZER_MODEL`). Every `modelCall` and `summarizer.summarize`
call requires an explicit `funding` argument. Provider `401`/`403` errors close
with `byo_auth_failed` (marking status `"invalid"`), Anthropic `400`
low-credit-balance errors close with `byo_credits_exhausted` (marking status
`"out_of_credit"` until a successful model call on the key or key replace), and `429`
errors close with `byo_limit_reached` after gateway retries, persisting only
HTTP status and classified reason (never raw provider diagnostic text), and never fall back to
Flow's key or credits. Activating a writer's Anthropic API key wakes any
`credits_exhausted`-blocked threads for that writer immediately instead of
waiting for the 15 s wake sweep. Compaction always runs on `'loop'`
and hands off its `'claude'` successor through the single dispatch loop in
`run-start.ts`. Swap preview calls `previewSwapTurnRoute`, `resolveTurnRunner`,
and `resolveRunnerStart` (passing `turns.hasSessionBeyond`) so a runner switch
reports `history_converted` and BYO targets report
`estimatedExtraInputCredits: null`.

Flow MCP executes tools and returns `_meta["meridian.flow/toolResult"]` without
writing `turn_blocks`; the Claude sink owns all blocks and events, buffers
`tool.end` until `response.completed` persists `tool_use`, and reconciles errored
`documentCommand` ends without `_meta` against `commands.resolveCommand`. A
harness turn resumes via `--resume --fork-session` so cancellation leaves prior
sessions immutable, and the finalizer records `external_session_ref` only when
the turn ends `complete` or `awaiting_answer`.

`loop/` stays free of Node APIs and `Buffer` (Biome enforces it) for a future
Durable Object move. Two operations still cross actors and need a design before
that move: [lineage cancellation](../spawn/lineage-cancellation.ts) locks
several threads in one transaction (wrapped in `asMultiThreadLocker`), and
[run sessions](../loop/run-session.ts) keep a process-wide map of active runs.
