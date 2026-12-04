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
[A Failed Attempt Is Forgotten](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/turns.md).

## Who decides

`chatMovedPast` in `@meridian/thread-client/view` is the one reader of "latest":
no closing turn (`isClosingRow`, drawn or not) follows the reply, so a divider
counts and so does an agent's message, which draws no row. `viewTranscript` decides
whether an older failed reply has a row, keeping one a card is anchored on
(`anchoredTurnIds`).

The client doesn't gate Retry on the chat being busy: whatever runs next takes its
Retry away, and the server refuses a Retry that races a run with a 409.

Provider classification never reads `turn.error` text. A decline is
`metadata.retryable === false` with `metadata.providerError` (`isProviderDeclined`).
It still offers Retry, which may succeed once the cause is fixed.

An inherited failed reply stays read-only. An unadmitted message's "Couldn't send."
Retry belongs to the writer row, not here.

## Retry, optimistically

Retry uses a new optimistic reply ID while retaining the failed turn. The
server/session turn replaces its stand-in by ID.

- **Refused** (409 `reply_retry_unavailable`, or `runtime_shutting_down`). Nothing
  was written. The stand-in goes, the snapshot refreshes, and the failed reply
  carries a generic refused card; the cause reaches `FailureLog`, not the writer. A
  completing reply clears it: `useRetryStandIns` records, per refusal, the replies
  already complete, and the card ends when another completes (durable turn status,
  no timers). A row landing below, or a reply that fails or is cancelled, doesn't
  clear it.
- **Lost request.** The entry stays held, failed, but is no stand-in, so the failed
  reply shows again with a card. Try again re-sends the same id. If the lost request
  landed, the server answers with the execution it started, or `retry_pending` (503)
  while it can't tell yet. Pending answers repeat the same id after `Retry-After`, up
  to `RETRY_PENDING_ATTEMPTS`; past that the request is lost again, retryable, never
  refused.
- **Its run ends without the reply.** The stand-in keeps the execution its Retry
  answered and the version of that answer's run-state record. Once the held record,
  at or past that version, shows no execution or another one, nothing will create
  the reply and the stand-in goes. A lost response has no version, so it waits for
  the writer. Placement next to a compaction is never evidence: a mode switch can
  sit between the failed reply and its compaction.

Pressing Retry moves focus to the transcript, because the button leaves with the
error block. A stand-in reads no lineage and live announcements skip it, so a lost
request isn't reported as a failed run.

Use the same stand-in lifecycle for reply and handoff brief Retry. Place a reply's
stand-in after adjacent write-mode switches but before a newer writer message.
