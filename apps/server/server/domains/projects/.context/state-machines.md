# Work state machines

A Work is a task inside a project. Its availability is two timestamps on its row, changed in
`adapters/work-repository/drizzle.ts`. Neither is the Work's `status`, which is free text the
model owns. The lifecycle contracts are in [CONTEXT.md](CONTEXT.md).

```mermaid
stateDiagram-v2
  state "archivedAt" as A {
    [*] --> active
    active --> archived: archive
    archived --> active: unarchive
    archived --> archived: arrived write kept in draft
  }
  state "deletedAt" as D {
    [*] --> present
    present --> deleted: softDelete under the write keys, ending its threads' runs
    deleted --> present: restore, whatever the deleted time
    deleted --> deleted: arrived write kept in draft
    deleted --> [*]: purge, 30 days after the delete
  }
```

- **Every lifecycle write takes the project key and publishes `{ workId }` through
  `FileAccessChanges` in the same transaction.** That publication is what makes the Work's
  notes, uploads and the documents only it has reconnect at their new access level; without it an archived Work
  stays writable in tabs that are already open. Purge included, each also wakes the project's
  browsers with the Work's `draft-hint` after commit (`WorkProjectionMutation.lifecycleChanged`),
  the hint a moved pending count sends, so another device's Works list and picker follow at once.
- **Delete marks what it took.** The Work's primary chats and results get `deletedByWorkId`, and
  restore clears exactly the rows carrying that mark. The Work's sources are not marked: a deleted
  Work's Scratch stays listed and readable, read-only, until purge, as an archived Work's does. No
  node is written: what is in Trash comes back as it was. A chat the writer
  trashed separately stays trashed
  ([thread trash](../../threads/.context/state-machines.md)).
- **Restore never reads the clock; the purge does.** A Work in Trash restores, even past 30 days,
  until the purge sweep takes it (`drizzle-work-purge.ts`, the only code that compares the deleted
  time with `deletionPurgeCutoff`). Both take the project key, and the purge checks the timestamp under it, so a restore never brings back a half-purged Work.
  A new lookup of a purged Work is a 404; an arrived write to it settles `returned` / `purged`.
- **A second press answers `already`.** Archive of an archived Work, unarchive of a live one,
  delete of a deleted one and restore of a live one store `done` with the Work and
  `settled: [{ rule: "already", state }]` (`lib/work-command.ts`); a restore of an archived live
  Work stores `already("archived")`, the state that held. Every Work route puts `settled` in its
  body beside the Work (`workAnswer`).
- **What changes a closed Work itself bounces.** A writer's rename or goal on an archived or
  deleted Work, and archive or unarchive of a deleted one, store `done`, change nothing, and
  carry the Work as it stands with
  `settled: [{ rule: "returned", why: "work_archived" | "work_deleted" }]`, so the client keeps
  the typed words (`orReturnedWhenClosed` in `lib/work-command.ts`). The app's update command reads
  `returned` as a failure: the field reopens with the typed words and "This Work is archived.
  Unarchive it to edit." (`WorkReturnedError`). The model's Work tool
  isn't a stored command: its `update` on a closed Work answers "Nothing changed: w1 is archived,
  so the update wasn't made." with the Work as it stands, not an error.
  Names may repeat (no unique index): a Work is told apart by its id and
  handle, and a name that matches two Works resolves to neither in the model's lookups
  (`context/owner-lookup.ts`), which answer with every handle (the lookup caps at 5 and says "5 or
  more" when full). Turn Undo/Redo checks handles only, never names.
- **Drafts outlive the delete** until purge, so restore finds them and the edits
  already in flight at archive or delete. Those writes answer `returned` with
  `kept: true`; new chats and editable room joins remain unavailable. Purge
  discards the draft's tree records.
- No Work, the project's Work for chats outside any task, is never archived (the
  `works_no_work_not_archived` check), and the repository refuses to change it
  (`WorkLockedError`, answered 400 `work_locked`).
- A caller that finds the Work unavailable gets `WorkLifecycleUnavailableError` with
  `missing`, `deleted` or `archived` ([`shared/work-lifecycle.ts`](../../../shared/work-lifecycle.ts))
  when changing Work metadata or starting a new binding. The writer's Work
  routes settle the closed metadata change as `returned`. `missing` is a lookup result,
  never a stored state.
