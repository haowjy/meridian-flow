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

Editing an earlier writer message or terminal compaction divider reuses the single bottom
Composer in Edit mode ([`useMessageEdit`](../useMessageEdit.ts)) backed by a separate
`editSession` slot on `ComposerSessionDraft` so the writer's normal unsent draft stays
untouched across Edit, Send, failure, Retry, Cancel, hand-back, and reload. Message submission
follows
[A command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md)
through the chat-submission journal with `editOfTurnId`.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> editing: Edit on a settled writer message, refusal card, failed-edit card (target on branch), or compaction divider
  editing --> editing: Edit a different turn or recover a rejected edit whose target is on branch (prepends changed open edit to normal draft)
  editing --> idle: Cancel or Escape with no picker open (discards edit; normal draft untouched)
  editing --> idle: Target leaves active branch, or recover a rejected edit whose target left (prepends changed edit to normal draft)
  editing --> submitting: send edited draft with editOfTurnId
  submitting --> idle: journalled in chat-submissions or enqueued in control queue (normal draft untouched)
```

Entering `editing` writes the loaded turn and its `loadedRevision` into
`ComposerSessionDraft.editSession` and highlights the edited turn (or every turn in a refused
batch) in the transcript. Cancel or
Escape (when no `@`/`/` picker or transient chrome layer is open) discards the edit on purpose
and restores the untouched normal draft; finishing
`submitting` clears `editSession` and restores the untouched normal draft. Whenever an open
edit closes for any other reason (its target leaves the active branch, another turn's Edit
opens, or a rejected edit recovers) and the writer modified it since load,
`ComposerSessionDraft` prepends the edit draft atop the normal draft before clearing or
replacing `editSession`. Rejected edits recover from the send-failed card's **Edit** action by
retiring the journal entry on the server and calling `recoverEdit` (loading into `editSession`
when the target is still on the active branch, or prepending to the normal draft and closing
`editSession` when the target left).

**Optimistic projection (`projectVisibleTurns`):** An in-flight edit (`status !== "error"`)
truncates the visible transcript at `editOfTurnId` and replaces the target with the optimistic
edit. Once an edit is rejected (`status === "error"`), it stops truncating and appends below
the authoritative `serverTurns`: because the server refused the edit, the active branch never
changed, so existing turns and any later messages sent in this tab or another stay visible
(including after reload) while the send-failed card remains on the edit. Clicking **Retry**
returns the entry to `pending` and re-applies truncation.

## Branch switch

One `<` / `>` version switch on a branched turn (a `branch` variant of `createHandBackOperation`
wired in [`useHandBack`](../useHandBack.ts)). Follows
[A command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> switching: pick sibling targetTurnId (mint requestId, POST /branch)
  switching --> idle: active-branch snapshot applied (prepends any handed-back queue)
  switching --> uncertain: no usable answer
  uncertain --> switching: replay with same requestId
  switching --> idle: structured refusal
```

Switching is allowed while a reply is streaming: the server cancels the live reply,
preserves its partial output on the departed branch, suspends any unanswered branch
version, and hands back ordinary queued follow-ups to the composer. Replaying the same
`requestId` after an unanswered response returns the server's stored outcome without
re-moving `active_leaf_turn_id` or cancelling a newer run.
