# Controls

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [queued controls](../loop/controls/thread-controls.ts)
- [Work binding](../loop/prompt/work-context.ts)
- [yield boundary](../loop/execution/execute-loop.ts)

See [transcript commands][commands] and [chat write target][mode].

## Queue order

Only `compact` is queued as a writer-facing thread control (`ask_resolved` is an
internal continuation control). Messages beat ordinary commands; commands only
run between replies. Manual compact needs a completed reply in the effective
transcript (inherited replies count), but short or already summarized history
is not a reason to skip an accepted compact.

## Write target pinning and boundary yield

A chat's write target (`threads.draft_id`: `null` = Auto-apply, `DraftId` = Draft N)
is updated immediately via `PUT /threads/:id/draft`, `work write_into`, or
`work switch` and is never queued in the inbox. Each assistant reply pins
`(workId, draftId)` on its `turns` row at run start (`replyBinding`). Every
model step, tool call, compaction bake, hosted Claude MCP call, background bash
pushback, and default `spawn` in that reply uses `replyBinding` until the reply
finishes.

If the writer changes `threads.work_id` or `threads.draft_id` mid-reply:
- `writer-turn-producer` classifies incoming writer messages as `"send"` rather
  than `"steer"` so they wait for the next reply.
- `next()` at a boundary does not adopt writer messages into the running reply
  and yields at completion (`end_turn`), so the next run picks up the new
  `(workId, draftId)` with one writer-only `write_target_switch` divider and one
  model workspace update.
- Ending the reply on its pinned target keeps every write and its receipt on one
  side, so Undo never spans targets.

If the AI itself moves the target in a loop-run primary chat (`work write_into` or
`work switch` whose settled placement differs from this reply's `replyBinding`, not
from the chat's stored target, so a writer's mid-reply pick that the AI then asks
for counts):
- The decision comes only from `setPlacement`'s own report: `reached` (the
  requested destination took effect, a no-op included) and the settled `binding`.
  An unreached call (unknown, archived or deleted Work, a gone draft) never
  retargets, even when the writer moved the chat mid-reply. The decision is made
  before any display read, and a failed receipt read still returns
  `targetChangedTo`; otherwise a committed change would leave the batch running on
  the old pin.
- The work tool returns `targetChangedTo` only when the loop set
  `continuesInRun`; the loop skips the rest of the batch with non-error results,
  so nothing after the change lands on the old target. The work tool has no
  executor timeout for the same reason: a timeout returns before the placement
  settles.
- At the next boundary (`retarget` on `DeliveryBoundary`) the turn completes and a
  successor assistant turn starts in the same run, pinned to the chat's live
  target, with the writer-only divider (when `draftId` changed) and the model's
  workspace update. It is the boundary compaction uses, so Stop, payer and
  mid-run compaction need nothing extra; writer messages waiting at that
  boundary join the successor, since it writes where the chat now does.
- An `ask_user` in the same batch ends the run as usual; the answer resumes
  through run start, which pins the live target.
- No bound beyond the run's own: each change costs a model step, like any other
  tool loop.
- Hosted Claude runs every MCP call on its token's binding and can't honour a
  mid-reply boundary, and subagents keep their reply whole, so both get "applies
  from the next reply" text and no successor.

[commands]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#only-history-rewriting-work-waits-between-replies
[mode]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/write-mode.md
