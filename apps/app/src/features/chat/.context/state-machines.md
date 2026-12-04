# Chat state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Work binding](../ComposerWorkControl.tsx)
- [queued controls](../thread-controls/thread-controls.ts)
- [derived chats](../derivation/derive-conversation.ts)

The chat feature's own machines. Product words are in the
[glossary](../../../../../../.context/glossary.md). The states a turn and a run go through are
the server's:
[runtime](../../../../../server/server/domains/runtime/.context/state-machines.md). The message
journal is in [chat-submissions](../../../client/chat-submissions/.context/state-machines.md).

## Composer Work binding

The picker closes on selection, but remains available while requests run.
The composer keeps no separate state for the selected Work. Each different
pick starts its own mutation in `useRebindThreadWork`.

```mermaid
stateDiagram-v2
  [*] --> optimistic: pick a different Work and patch the binding
  optimistic --> sent: send the move
  sent --> settled: request ends and refreshes the thread and chat lists
  settled --> [*]
```

The composer reads the thread's own binding. The sidebar groups the patched row
under that ID but keeps its saved Work pick, including None. The shared thread
list and snapshot patch does not depend on the Work's title. A successful local
move is announced. A live binding projection that changes the active chat's
cached binding is also announced; a projection confirming the optimistic pick
does not announce it again.

A structured refusal shows “Couldn't change Work”. If the request has no usable
answer, the next server read can restore the old binding without a message.

The move has no durable command record. A reload or disconnect while sending can
lose it. The patch does not cancel reads already in flight; an older read can
briefly put the row back in its old Work. A move from another tab can also
interrupt the local display before the next authoritative read. A later pick
replaces the visible choice at once, but the server saves requests in the
order it applies them. A message sent before a move lands can still use the
old Work. There is no extra binding cursor, retry loop, or ordering handshake.

## Queued control

One compaction request or write-mode switch the writer made while a reply was running, so
it waits in the queue
(`controlsReducer` in [`thread-controls/thread-controls.ts`](../thread-controls/thread-controls.ts)). An entry has two independent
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

Keep an entry until it has removal proof. The run record can drop an item
before its control turn reaches the transcript, and an old record may simply
predate admission. See [queued compaction](compaction-surfaces.md#queued-commands).

## Fork and handoff creation

A chat created from another one, shown before the server has it (`DerivationStatus` in
[`derivation/derive-conversation.ts`](../derivation/derive-conversation.ts)). A fork keeps the conversation up to a chosen turn; a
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
