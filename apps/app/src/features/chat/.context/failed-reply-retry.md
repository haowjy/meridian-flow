# Failed-reply Retry

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [retry card](../ChatCards.tsx)
- [retry eligibility](../../../../../../packages/thread-client/src/run-state/retry.ts)
- [retry caller](../ChatView.tsx)

Nothing retries a failed reply in the background, so the writer retries it from the
reply itself. Who sees a failure and for how long is in
[Failures](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/failures.md);
what forgetting does is in
[A failed reply fails once](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/turns.md).

## Who decides

Any later closing turn, drawn or not (including a divider or an agent's message),
ends a reply's Retry. Keep an older failed reply mounted while a card is anchored
on it.

The client doesn't gate Retry on the chat being busy: whatever runs next takes its
Retry away, and the server refuses a Retry that races a run with a 409.

Provider classification never reads `turn.error` text. A decline is
`metadata.retryable === false` with `metadata.providerError` (`isProviderDeclined`).
When the declined reply is local and answered one or more local writer messages
(`reservedForUserTurnIds`), the card shows the provider's message as a note and offers
**Edit message**, opening Composer Edit on the first writer message in the batch
(preloading the full batch in order so sending creates sibling version `2 / 2` on the
clean prefix while the refused attempt remains reachable as `1 / 2`). This works even
when tools ran before the refusal or on older turns. Otherwise (no local writer message,
such as a handoff or system run) it falls back to Retry, which may succeed once the
cause is fixed.

An inherited failed reply stays read-only. An unadmitted message's "Couldn't send."
Retry belongs to the writer row, not here.

## Retry, optimistically

Retry uses a new optimistic reply ID while retaining the failed turn.

- **Refused** (any 409, or `runtime_shutting_down`): nothing was written. Drop
  the stand-in, refresh the snapshot, and show a generic refused card (cause
  goes to `FailureLog`, not the writer). Clear it only when another reply
  completes—never on a timer, a new row below, or a failed or cancelled reply.
- **Lost request:** re-send the same ID on Try again and never show it as
  refused. Repeat the same ID on 503 `retry_pending` after `Retry-After` up to
  the attempt cap, then treat it as lost again.
- **Run ended without the reply:** drop the stand-in once the run-state record
  at or past the Retry answer's version shows no execution or another one.
  Compaction placement is never evidence because a mode switch can sit between
  a failed reply and its compaction.

Pressing Retry moves focus to the transcript, because the button leaves with the
error block. A stand-in reads no lineage and live announcements skip it, so a lost
request isn't reported as a failed run.

Use the same stand-in lifecycle for reply and handoff brief Retry. Place a reply's
stand-in after adjacent write-mode switches but before a newer writer message.
