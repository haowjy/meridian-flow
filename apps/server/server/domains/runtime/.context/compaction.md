# Runtime compaction

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [wrap-up](../loop/compaction/compaction-phase.ts)
- [context re-show](../loop/compaction/important-files.ts)
- [continuation](../loop/compaction/compaction-successor.ts)
- [projection](../loop/compaction/compaction-revisions.ts)

Policy: [wrap-up and compaction][notes], [ranked re-show][reshow] and
[transcript controls][commands].

## Protocol

Reserve the placeholder before the unlocked summary call. The summary's
reference reads belong to that placeholder; a moved leaf retries successor
preparation, never the paid summary. Complete the placeholder, update the
binding and bake, and reserve the successor together. Yield for a due
write-mode switch without acknowledging the messages behind it. A target the
AI's own tool call moved is not a yield: that boundary may compact, and the
placeholder and its successor pin the chat's live target and keep the task
going ([controls](controls.md#write-target-pinning-and-boundary-yield)).

Estimates are planning inputs, not provider refusals. If the minimal context
doesn't fit, compact what can be cut or let the provider judge the request.
Only an actual provider overflow with no history left to cut becomes
`context_too_large`. A failure in the successor doesn't erase the summary.

Persist the wrap-up marker, not an in-memory continuation flag. Leave one
full wrap-up window in the automatic compaction target; otherwise an
uncuttable prefix can trigger compaction on every turn. See the
[wrap-up machine](state-machines.md#compaction-wrap-up).

## Important files

Re-show reads belong to the new epoch. Record links and observation
frontiers for exactly the reference blocks kept by the winning completion,
not for speculative successor attempts. Each kept re-show read also acts as
the new epoch's first touch for its folder `AGENTS.md` (outermost first,
counted inside `reshowBudgetTokens`, with `instructions:<documentId>`
recorded in `ModelEvidence` only on the winning completion). Retained-tail
`tool_result` and `@`-reference copies of pre-compaction folder instructions
are stripped once via `elisions` (`treatment: "instructions"` or cleared
alongside document elision) so post-compaction reloads never sit beside
stale copies.

## Projection

Use the same `projectActiveHistory` for requests and summaries.
Tool notices outside the effective bake don't survive. Freeze whether the
summary heading could advertise `thread_history` at completion; a later
tool notice must not rewrite it. Old turns without the fact omit the hint.
A Retry keeps its pinned writer messages outside the summarized span.

## Failure, cancellation, and images

Settle the paid rows and placeholder before yielding or ending the execution.
If the ending transaction fails, orphan recovery owns the placeholder.
Stop leaves late arrivals queued.

Only successful compaction rebalances excluded media; it must not evict
current inclusions. The compaction turn owns the new decisions so a fork
inherits them only when it inherits that turn.

[notes]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/compaction.md#wrap-up-then-summarize
[reshow]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/compaction.md#re-show-only-the-text-that-fits
[commands]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#only-history-rewriting-work-waits-between-replies
