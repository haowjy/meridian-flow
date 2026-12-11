# Fork and handoff

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [navigation and creation](../derivation/derive-conversation.ts)
- [chat surface](../ChatView.tsx)
- [chat navigation](../ChatContextNavigation.tsx)

The contracts are the server's ([`threads/domain/derive-conversation.ts`](../../../../../server/server/domains/threads/domain/derive-conversation.ts), the
windowed thread snapshot's `inherited` field, the transcript route's `effective`
range with `crossSegments=true`, and the handoff seed codecs). Code lives in
[`derivation/`](../derivation).

## The actions

Hand off can cut at a settled writer message even if the reply still streams.
Queued, sending and failed messages offer none: they'd move the cutoff back
silently. Saving chat setup is separate from starting a handoff; only the explicit
Start new chat action derives a conversation. Forking your own chat retains the
setup; someone else's shared chat uses a pickable Agent from your catalog,
without inheriting their overrides.

## Navigate first

Journal the destination and navigate before POST. Reload and Retry use the
same ID, and submission recovery waits for creation. The optimistic prefix
omits model responses because the server's inherited read lacks them; Info
must not flash and vanish.

## The brief card

The brief is not an inbox item: it holds the destination like a reply but has
no lease. Messages chain after it. Revalidate on its thread-status signal.
Only the newest seed can carry a failure or Retry; a busy chat queues Retry
without a second press. Waiting or ambiguous answers keep the same ID; a refusal
drops the stand-in. Stop targets a seed the server has, then restores focus to Retry.

Freeze the source title for display so later renames can't rewrite the
derivation's seed, never for navigation. A trashed source is named but not an
active door because a deleted chat cannot open.

## The inherited view

Inherited rows belong to their source, never count as the current reply, and
offer no interrupt answers or divider actions. If the prefix read fails with
nothing to show, put Retry where the inherited rows go.

A child's seed is a delivery, not a writer bubble, so its source link has a
dedicated row. The parent names the same source from the durable card, not the
earlier spawn frame. Never display the model's `fromThreadRef` handle.
