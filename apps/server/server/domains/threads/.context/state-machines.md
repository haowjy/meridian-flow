# Thread trash state machine

Trash does not determine [run liveness](../../runtime/.context/state-machines.md).

## Trash

```mermaid
stateDiagram-v2
  [*] --> visible
  visible --> deleted: transitionThreadTrash(deleted), request run cancellation
  deleted --> visible: transitionThreadTrash(visible), if restorable
```

Delete stops under the parents-first chat lock order. Restore cannot revive a Work cascade or a lineage whose root Work is deleted. If only the thread’s own binding is unavailable, restore to No Work.

## Lineage draft

A lineage draft stays live while any member is visible.

```mermaid
stateDiagram-v2
  [*] --> live
  live --> frozen: last visible chat goes to Trash
  frozen --> frozen: arrived write kept and answered returned
  frozen --> live: restore a member
  frozen --> [*]: project deleted
```

No new edit join after freeze. Arrived writes stay in the hidden draft or Scratch and appear after restore. There is no frozen-lineage expiry before project deletion.
