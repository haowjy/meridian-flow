# Chat state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Work binding](../ComposerWorkControl.tsx)
- [queued controls](../thread-controls/thread-controls.ts)
- [derived chats](../derivation/derive-conversation.ts)
- [message edit](../useMessageEdit.ts)
- [branch switch](../useBranchSwitch.ts)

The chat feature's own machines. Product words are in the
[glossary](../../../../../../.context/glossary.md). The states a turn and a run go through are
the server's:
[runtime](../../../../../server/server/domains/runtime/.context/state-machines.md). The message
journal is in [chat-submissions](../../../client/chat-submissions/.context/state-machines.md).

## Composer Work binding

```mermaid
stateDiagram-v2
  [*] --> optimistic: pick a different Work and patch the binding
  optimistic --> sent: send the move
  sent --> settled: request ends and refreshes the thread and chat lists
  settled --> [*]
```

Don't announce a live binding projection that only confirms the optimistic pick.
A structured refusal shows "Couldn't change Work"; an unanswered request reverts
on the next server read. A Work move has no durable command record, retry loop
or ordering handshake, and accepts the costs: a reload or disconnect while
sending can lose it, an older read in flight can briefly show the old Work, and a
message sent before the move lands can still use the old Work.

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

Removal-proof rules are in [queued compaction](compaction-surfaces.md#queued-commands).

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

## Message edit

Editing a settled local writer message or terminal compaction divider in the bottom composer
([`useMessageEdit`](../useMessageEdit.ts)). Unsent composer content is stashed on entry and
restored on Cancel, Escape, Send, target disappearance, or leaving the chat.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> editing: Edit on a local settled message or terminal compaction divider
  editing --> editing: Edit a different turn (keeps original stash)
  editing --> idle: Cancel, Escape, target leaves active branch, or Send commits
```

## Branch switch

Switching a branched turn to a sibling version (`createBranchSwitchOperation` wired in
[`useBranchSwitch`](../useBranchSwitch.ts)). Follows
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> switching: click < or > (records command in session draft)
  switching --> idle: confirmed (applies returned snapshot, prepends any handed-back queue)
  switching --> failed: refused, ambiguous, unsaved, or unwritten
  failed --> switching: Try again
  failed --> idle: Dismiss (refused) or another tab reconciles
```
