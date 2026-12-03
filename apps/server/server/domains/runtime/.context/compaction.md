# Runtime compaction

Compaction reserves a placeholder C at a run boundary, makes one unlocked call to
the shared [summarizer](summarizer.md), then commits a successor reply B that
opens a prompt epoch. Policy is in the KB: [run preparation][kb-run-prep],
[summary and overflow][kb-summarizer], the [notes step][kb-notes],
[ranked re-show][kb-reshow] and [`/compact`][kb-commands].

## Protocol

Reservation, summary preparation, and successor completion are separate
transitions around the unlocked provider call:

1. The boundary's preparation commit reserves C with its trigger and consumes
   the selected compact command. Estimation never refuses a turn or a compaction
   locally: even when the request or minimal tail is estimated above
   `hardFitLimitTokens`, Flow still compacts cuttable history (or dispatches
   directly if nothing compactable exists) and lets the provider report
   `context_overflow`, billing at the provider's reported usage. Preparation
   fails with `context_too_large` only after a provider `context_overflow` when
   no non-summary turns remain to compact.
2. The summary phase prepares a provisional completed C, then prepares late
   arrivals. Reference reads belong to C; B does not exist until successor
   commit.
3. Successor commit joins paid-summary settlement, the binding refresh (when the
   top-level chat's Agent or an invoked skill has a newer save, see
   [request assembly](request-assembly.md); a failed catalog read keeps the binding),
   `beginPromptEpoch`, adoption,
   notice consumption, and B's reservation. A moved leaf repeats successor
   preparation only, never the summary call.

The stored warn marker (notes step) tells the model the conversation is nearing its context
limit and will be summarized soon, so it can keep working normally while saving durable canon
or world state in the Space and working notes in `.meridian/scratch/`. History replays the marker as
stored inside the usual system-update wrapper during that epoch, and `isRetainableAfterCompaction`
drops it from post-compaction retained tails.

Policy numbers live in `apps/server/server/lib/gateway/model-catalog.json` (validated in
`model-catalog.ts` and injected via `compactionPolicyFor`), never hardcoded in
`domains/runtime/`. `resolveCompactionTrigger` and `estimateRequestTokens` live in
`@meridian-flow/runtime/gateway` (Flow's `loop/compaction/estimate.ts` keeps only
`estimateTurnTokens` for persisted turns): `resolveCompactionTrigger` computes
`warnThresholdTokens`, `compactThresholdTokens`, `hardFitLimitTokens`, and
`outputReserveTokens` from the model's `contextWindow`, `maxOutputTokens`, and policy
(`budgetTokens`, `outputReserveCeilingTokens`, `wrapUpRoomFraction`). Request preparation
(`loop/request-preparation.ts`) uses one baseline-anchored token estimate
(`estimateRequestTokens`) for warn, compact, and fit checks; `loop/compaction/decision.ts`
and `plan.ts` plan the cut, `notes-step.ts` builds the wrap-up marker, and
`loop/compaction-successor.ts` prepares C's successor.

Warn state is derived from persisted history (`hasUncompactedCompactionNotes` since the latest
complete compaction) rather than in-memory continuation state; see
[Compaction wrap-up](state-machines.md#compaction-wrap-up). All normal tools remain enabled
during the warn room (`tokens <= compactThresholdTokens`). On a writer chat, a finished reply
(`end_turn`) compacts eagerly right after the reply completes while the prompt cache is still
hot; tool continuations past `compactThresholdTokens` compact mid-run and continue the task
directly, while an interrupted run (`ask_user`, subagent completion, Stop, or crash) compacts
first on the next run. Automatic compaction reserves a full wrap-up room below
`warnThresholdTokens` (`warnThresholdTokens - (compactThresholdTokens - warnThresholdTokens)`)
for both optional tail retention and the minimal-tail check: if un-cuttable context (system
prompt, pinned turns, and minimal tail) cannot leave that room, automatic compaction is
skipped and the chat generates up to `hardFitLimitTokens` instead of compacting on every
turn.

A message waiting behind a queued write-mode switch makes the successor commit
[yield](controls.md#the-yield) instead: C completes with its own outcome and no B
is reserved.

The summary block's token count describes the compacted base before late
arrivals. Prepared `elisions` and settled summarizer telemetry both reach
`beginPromptEpoch`; telemetry never enters model text.

## Important files

Post-compaction re-show (`loop/compaction/important-files.ts`) re-reads priority documents
into the new epoch; selection, budget and evidence rules are in [ranked re-show][kb-reshow]. Each
admitted read persists on C as a reference snapshot, and the projector keeps those
block ids, so completion hands the document side the shown links and observation frontiers of
the exact blocks the model receives, in its transaction. Only the winning completion
records them; a retried successor preparation reads again.

## Projection

`projectActiveHistory` is the only public active-history projector, used
by request assembly, summary preparation and handoff. It drops tool notices
outside the effective bake before projecting C and its tail. When C completes,
it stores `historyReadable` in its turn metadata, based on whether its new bake
holds `thread_history` (declared or deferred). The projector uses that fact for
the summary heading without loading the bake. A later tool notice can change
access without rewriting the heading in the cached prefix. Compactions written
without the field omit the `thread_history` hint; no backfill is needed.

A compaction led by a Retry pins the messages the retry keeps
(`pinnedRequestTurnIds` is the outstanding messages plus `retryReservedFor`), and
the blocks it summarizes are intersected with the kept turns.

## Failure, cancellation, and images

Late arrivals get their own preflight and are dispatched on the new prompt
epoch; if the provider reports `context_overflow` and no non-summary turns
remain to compact, B fails with `context_too_large`. C still commits.

A live unexpected error closes C, settles its rows, fails B below late arrivals,
acknowledges the receipt and releases the lease in one transaction. If that
transaction fails, orphan recovery owns C and nothing further settles. Stop aborts
the summary and settles its rows on cancelled C; late arrivals stay queued.

Complete compaction is the only media-limits rebalance seam. It projects late
arrivals first, then admits retained excluded candidates newest-first, each placed
by the model's media limits (`mediaLimits`), without evicting existing inclusions. Missing or transiently unresolved assets keep prior
decisions; unexpected resolution errors fail preparation. C owns these decisions,
so a fork inherits them only when its cutoff includes C.

[kb-run-prep]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#preparing-a-run-select-prepare-validate-commit
[kb-summarizer]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/compaction.md#two-summary-paths
[kb-notes]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/compaction.md#wrap-up-then-summarize
[kb-reshow]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/compaction.md#re-show-only-the-text-that-fits
[kb-commands]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#only-history-rewriting-work-waits-between-replies
