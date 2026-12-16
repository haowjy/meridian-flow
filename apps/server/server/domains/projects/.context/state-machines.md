# Work state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [archive transitions](../update-work.ts)
- [Work removal](../delete-work.ts)
- [restore](../domain/work-restore.ts)
- [purge](../adapters/drizzle-work-purge.ts)

Availability is separate from the model-owned status text. See the [lifecycle contracts](CONTEXT.md#lifecycle-contracts).

```mermaid
stateDiagram-v2
  state "archivedAt" as A {
    [*] --> active
    active --> archived: archive
    archived --> active: unarchive
    archived --> archived: arrived content write kept, metadata saved
  }
  state "deletedAt" as D {
    [*] --> present
    present --> deleted: softDelete under the write keys, ending its threads' runs
    deleted --> present: restore (immediate Undo, turn-receipt Undo, or ops recovery)
    deleted --> deleted: arrived write kept in draft
    deleted --> [*]: purge, 30 days after the delete
  }
```

Restore backs immediate delete Undo, turn-receipt Undo, and 30-day backend/ops recovery; once the immediate Undo window closes, no writer-facing UI shows deleted Works or offers Restore. Restore does not read the clock; it stays available until purge. Restore and purge both take the project key, so there is no half restore. A repeated lifecycle action settles against the state it finds.

Archive stops new edit sessions, not metadata or draft writes already sent. Deleted metadata writes return without changing the row; arrived draft writes may be kept. No Work never archives. Names may repeat: model lookups and Undo use handles rather than guessing between matches.
