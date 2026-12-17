# Controls

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [queued controls](../loop/controls/thread-controls.ts)
- [Work binding](../loop/prompt/work-context.ts)
- [yield boundary](../loop/execution/execute-loop.ts)

See [transcript commands][commands] and [chat write target][mode].

## Queue order

Only `compact` is queued as a thread control. Messages beat ordinary commands;
commands only run between replies. Manual compact needs a completed reply in
the effective transcript (inherited replies count), but short or already
summarized history is not a reason to skip an accepted compact.

## Write target pinning and boundary yield

A chat's write target (`threads.draft_id`: `null` = Auto-apply, `DraftId` = Draft N)
is updated immediately via `PUT /threads/:id/draft` or `work write_into` and is
never queued in the inbox. Each assistant reply pins `(workId, draftId)` on its
`turns` row at run start (`replyBinding`). Every model step, tool call, compaction
bake, hosted Claude MCP call, background bash pushback, and default `spawn` in
that reply uses `replyBinding` until the reply finishes.

If `threads.work_id` or `threads.draft_id` changes mid-reply:
- `writer-turn-producer` classifies incoming writer messages as `"send"` rather
  than `"steer"` so they wait for the next reply.
- `next()` at a boundary does not adopt writer messages into the running reply
  and yields at completion (`end_turn`), so the next run picks up the new
  `(workId, draftId)` with one writer-only `write_target_switch` divider and one
  model workspace update.
- Ending the reply on its pinned target keeps every write and its receipt on one
  side, so Undo never spans targets.

[commands]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#only-history-rewriting-work-waits-between-replies
[mode]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/write-mode.md
