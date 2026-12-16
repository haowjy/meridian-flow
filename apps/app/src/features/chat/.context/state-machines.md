# Chat state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Work binding](../ComposerWorkControl.tsx)
- [queued controls](../thread-controls/thread-controls.ts)
- [derived chats](../derivation/derive-conversation.ts)
- [message edit](../useMessageEdit.ts)
- [hand-back and branch switch](../useHandBack.ts)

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
handoff starts fresh with a settled seed pointing back to the old chat. The writer is taken to the new chat first; see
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

Editing an earlier writer message or terminal compaction divider opens an inline `Composer`
in place on that turn ([`InlineEditComposer`](../InlineEditComposer.tsx),
[`useMessageEdit`](../useMessageEdit.ts)) while the bottom `ChatComposer` keeps its own normal
unsent draft undisturbed. Message submission follows
[A command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md)
through the chat-submission journal, whose
[draft and recovery contract](../../../client/chat-submissions/.context/CONTEXT.md) owns
keeping the normal unsent draft separate from the active edit.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> editing: Edit on a settled writer message, refusal card, failed-edit card (target on branch), or compaction divider
  editing --> editing: Edit another turn, or recover a rejected edit whose target is still on branch
  editing --> idle: Cancel or Escape with no picker or transient layer open (discards edit)
  editing --> idle: Target leaves active branch, or recover a rejected edit whose target left
  editing --> submitting: send edited draft
  submitting --> idle: accepted into submission journal or control queue
```

Cancel, Escape (only when no `@`/`/` picker or transient chrome layer is open), and Send close
the edit on purpose and leave the writer's normal unsent draft untouched. Any involuntary close
(the target leaves the active branch, another edit opens, or a rejected edit recovers) must
rescue modified edit text by prepending it ahead of the normal draft so the writer never loses
typed words.

When an edit is rejected by the server, the active branch never changed, so the failed edit
must stop truncating the transcript and must not hide later turns; see
[Turn reduction](../../../../../../packages/thread-client/.context/CONTEXT.md#turn-reduction)
for the projection contract.

## Branch switch

One `<` / `>` version switch on a branched turn ([`useHandBack`](../useHandBack.ts)). Follows
[A command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> switching: pick sibling version (mint requestId, POST /branch)
  switching --> idle: active-branch snapshot applied (prepends any handed-back queue)
  switching --> uncertain: no usable answer
  uncertain --> switching: replay with same requestId
  switching --> idle: structured refusal
```

Switching is allowed while a reply is streaming; see
[Stop and hand-back](../../../../../server/server/domains/runtime/.context/delivery.md#stop-and-hand-back)
for the server's departure rules. After an unanswered response, replay the same `requestId` so
the server returns its stored outcome without moving the active branch again or cancelling a
newer run.
