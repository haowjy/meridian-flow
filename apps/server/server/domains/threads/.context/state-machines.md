# Thread trash state machine

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [thread Trash](../adapters/drizzle/thread-repository.ts)
- [lineage visibility](../adapters/drizzle/top-primary-chat.ts)
- [draft lifecycle](../../collab/adapters/drizzle-work-drafts.ts)

Trash does not determine [run liveness](../../runtime/.context/state-machines.md).

## Trash

```mermaid
stateDiagram-v2
  [*] --> visible
  visible --> deleted: transitionThreadTrash(deleted), request run cancellation
  deleted --> visible: transitionThreadTrash(visible), if restorable
```

Delete stops under the parents-first chat lock order. Restore cannot revive a Work cascade or a lineage whose root Work is deleted. If only the thread’s own binding is unavailable, restore to No Work.

## No Work draft

A No Work draft stays live while any chat naming it is visible. Scratch has
its own liveness rule: any visible member of its lineage.

```mermaid
stateDiagram-v2
  [*] --> live
  live --> frozen: last visible chat naming it goes to Trash
  frozen --> frozen: arrived write kept and answered returned
  frozen --> live: restore a chat naming it
  frozen --> [*]: project deleted
```

No new edit join after freeze. Arrived writes stay in the hidden draft and appear after restore. There is no frozen-lineage expiry before project deletion yet ([#1973](https://github.com/haowjy/meridian-flow/issues/1973)).
