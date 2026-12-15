# Controls

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [queued controls](../loop/controls/thread-controls.ts)
- [mode switch](../loop/controls/write-mode-switch.ts)
- [Work binding](../loop/prompt/work-context.ts)
- [yield boundary](../loop/execution/execute-loop.ts)

See [transcript commands][commands] and [chat write mode][mode].

## Queue order

Messages beat ordinary commands; commands only run between replies. A
message behind a queued switch must be answered in the new mode. Yield to
apply that switch even if earlier messages are also waiting. A lone switch
never starts an execution. Idle prefix materialization stops at the switch
without applying it or yielding.

Manual compact needs a completed reply in the effective transcript (inherited replies count), but short or already summarized history is not a reason to skip an accepted compact.

## The yield

Yield before spending or starting a successor. Recheck under the thread
lock so a new switch still fences the messages; cancellation wins over a
success close. Don't adopt those messages or consume peeked notices. A
compaction placeholder still completes with its own outcome. The ordinary
release wake picks up the pending work.

## Applying a switch

Commit the mode, stored switch boundary, acknowledgement and run
reservation together. Failed admission leaves the switch pending. Prepare
a due switch under the lock: a speculative projection would have to
substitute the new mode and leaf at every Work-context, prompt, tool and
position seam. A missed seam runs the answer in the old mode.

The Work default follows the writer's choice immediately, not the later
apply; model switches don't change it. A fork or handoff starts in the mode
the writer sees, a child in the running parent's applied mode.

A switch turn owns no document receipt. Ending the execution at the switch
keeps every write and its receipt on one side, so Undo never spans modes.

## Cancel-out

Withdrawal and start reservation share the thread lock; replay of a withdrawn control cannot schedule it again.

Keep at most one queued switch (writer and model switches share one queue, and
switching back cancels both silently) so server journal order stays the one
clock without merging queued pairs. Persist an acknowledged answer for a
same-mode request or switch-back so replay cannot cancel a newer switch.

[commands]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#only-history-rewriting-work-waits-between-replies
[mode]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/write-mode.md
