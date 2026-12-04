# Work draft races and restore

[`scripts/probe-work-drafts.ts`](../../../../../scripts/probe-work-drafts.ts) runs the production adapters (`createDrizzleWorkDrafts`,
the rooms, the Works boundary, the thread-Works repository) over its own `lfd_probe_*` database
and prints one line per check. No stack.

```sh
pnpm dev:infra   # Postgres
node --import tsx apps/server/scripts/probe-work-drafts.ts
```

Watch for a save landing on a purged draft and for a chat move leaving counts wrong on either Work. In an owned mock stack, apply a draft-created paragraph alone, then Apply all at Work scope and undo it. For a turn restore, retype part of the draft before Undo turn; the writer's words survive, including after the Undo of the restore.
