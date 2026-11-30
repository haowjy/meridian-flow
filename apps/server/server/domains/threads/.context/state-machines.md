# Thread trash state machine

A thread (a chat) is filed as visible or in the Trash, changed in `domain/thread-trash-lifecycle.ts`.
That does not say whether a run is live: that is the
[run lease](../../runtime/.context/state-machines.md), and turn status is documented there too.

## Trash

`threads.deleted_at`: null is `visible`, set is `deleted`.

```mermaid
stateDiagram-v2
  [*] --> visible
  visible --> deleted: transitionThreadTrash(deleted), request run cancellation
  deleted --> visible: transitionThreadTrash(visible), if restorable
```

- **Request cancellation first, then lock.** Delete asks the thread's run and its
  subagent subtree to stop (`stopThreads`), which takes chat locks parents first
  and after the ask rows. A document command the run already dispatched checks
  its owner under the project key before the run records the result.
- **Restore is refused** when the thread was deleted by a Work delete (`deletedByWorkId`), or
  the Work of its root chat is deleted: those come back only with the Work. When the thread's
  own Work is unavailable, restore moves it to No Work.

## Lineage draft

A No Work lineage is live while at least one member is visible. Its draft and
Scratch can survive every member going to Trash.

```mermaid
stateDiagram-v2
  [*] --> live
  live --> frozen: last visible chat goes to Trash
  frozen --> frozen: arrived write kept and answered returned
  frozen --> live: restore a member
  frozen --> [*]: project deleted
```

A new editing session cannot join the frozen draft. An arrived write from the
bound lineage stays in its draft or hidden Scratch and answers `chat_frozen`
with `kept: true`. Restore reveals what landed. There is no retention job for a frozen
No Work lineage: its draft and Scratch stay until the project is deleted.
