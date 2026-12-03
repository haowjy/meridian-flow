# Chat state machines

The chat feature's own machines. Product words are in the
[glossary](../../../../../../.context/glossary.md). The states a turn and a run go through are
the server's:
[runtime](../../../../../server/server/domains/runtime/.context/state-machines.md). The message
journal is in [chat-submissions](../../../client/chat-submissions/.context/state-machines.md).

## Composer Work binding

The composer uses the toolbar's picker and React Query's mutation status
(`useRebindThreadWork`). It has no separate state for the selected Work.

```mermaid
stateDiagram-v2
  [*] --> available
  available --> sending: pick a different Work, patch the binding and close the picker
  sending --> available: request settles, refresh the thread and chat lists
```

The composer reads the thread's own binding. The sidebar groups the patched row
under that ID but keeps its saved Work pick, including None. The shared thread
list and snapshot patch does not depend on the Work's title. A successful local
move is announced. A live binding projection that changes the active chat's
cached binding is also announced; a projection confirming the optimistic pick
does not announce it again.

A structured refusal shows “Couldn't change Work”. If the request has no usable
answer, the next server read can restore the old binding without a message.
While the request is pending its trigger stays focusable but the picker cannot
reopen. There is no separate timeout: a request that never answers keeps the
control busy until the browser ends it.

The move has no durable command record. A reload or disconnect while sending can
lose it. The patch does not cancel reads already in flight; an older read can
briefly put the row back in its old Work. A move from another tab can also
interrupt the local display before the next authoritative read. A message sent
before the move lands can still use the old Work. There is no extra binding
cursor, retry loop, or ordering handshake between the move and chat sends.

## Queued control

One compaction request or write-mode switch the writer made while a reply was running, so
it waits in the queue
(`controlsReducer` in `thread-controls/thread-controls.ts`). An entry has two independent
parts: sending it, and withdrawing it.

```mermaid
stateDiagram-v2
  state "send" as S {
    [*] --> sending: enqueue
    sending --> sent: enqueued, and the server listed it
    sending --> finished: enqueued, and the server had already handled it
    sending --> failed: enqueue_failed
    failed --> sending: retry
    sent --> [*]: a server record lists it, the record is the truth from here
  }
  state "withdrawal" as W {
    [*] --> withdrawing: withdraw
    withdrawing --> settled: withdrawn
    withdrawing --> w_failed: withdraw_failed
    state "failed" as w_failed
    w_failed --> withdrawing: withdraw again
    settled --> [*]
  }
```

The row the writer sees (`queuedControls`) is `withdraw_failed` when a withdrawal failed,
hidden while one is in flight or settled, else `failed` or `sending` from the send, else
`queued`.

- **An entry leaves only on proof.** `reconcile` deletes one when the server answered it, or
  when a record newer than the last one that listed it no longer does and the history has
  caught up to that point (`droppedAt`). An older record that lacks the entry may simply
  predate its admission, and deleting on it makes the row vanish and come back.
- `withdraw_not_found` and `hide_switch` delete the entry at once.

## Fork and handoff creation

A chat created from another one, shown before the server has it (`DerivationStatus` in
`derivation/derive-conversation.ts`). A fork keeps the conversation up to a chosen turn; a
handoff starts fresh from a brief the model writes about the old chat. The writer is taken to the new chat first; see
[fork-and-handoff.md](fork-and-handoff.md).

```mermaid
stateDiagram-v2
  [*] --> creating: the writer forks or hands off, and lands on the new chat
  creating --> created: the server's idempotent create succeeds
  creating --> failed: the create fails
  failed --> creating: retry
  created --> [*]: the tab forgets it
```

`created` is kept until the tab forgets the chat so the destination never flashes empty
between the optimistic view and the server's. A failure is shown on the destination, where
the writer already is.

## Projections, not machines

These read like states but have no transitions of their own; the view computes them every render:

- The composer offers the Agent picker in writable primary chats. Subagent chats keep
  their spawn binding. The handoff action depends separately on a cutoff.
- `BriefCardState`, the card for a handoff's brief (`derivation/handoff-seed.ts`): `generating` for `pending` or `streaming`,
  `ready` for `complete`, `stopped` for `cancelled`, `failed` otherwise. A pending local Retry
  reads "Handoff brief queued" until the chat is free or the seed reaches the server.
- `DividerState`, the line that marks a compaction in the transcript (`compaction/compaction-model.ts`): `pending`, `complete`, `failed`,
  `cancelled`, from the compaction turn.
