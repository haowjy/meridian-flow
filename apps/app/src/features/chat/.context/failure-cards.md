# Chat failure cards

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [failure surfaces](../ChatCards.tsx)
- [wording](../chat-card-copy.ts)
- [transcript announcements](../TranscriptNotice.tsx)

Only `chatCards` (`@meridian/thread-client`) decides which card exists, its copy
key, its action and its anchor. Who sees a failure and for how long is in
[Failures](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/failures.md).

A running subagent's failed Stop is the exception: its transcript card draws
`handBackCards` under its row, because the failure is the child's, not this chat's.

## Announcing

`useChatCardAnnouncer` speaks each card key once, and only for a card the writer
watched appear: a card already present when the history settles is silent. It clears
the live region when the card ends. A card doesn't pass `announce`, and hooks don't
call `announceError` for a chat failure.

## Feed availability

Recovery from a terminal socket close or refused subscription needs the affected
subscription to acknowledge catch-up, not just socket reconnect. `ConnectionLine`
only describes transient reconnects.

## Failure logging

Command owners log `FailureLog.record` at transitions under the card's occurrence
key; rendering and announcing never log. Failure logs never carry message, prompt,
response or exception text, and ingest failure never changes an outcome. Missing
or foreign targets lose thread/turn correlation; owned deleted targets keep it.
