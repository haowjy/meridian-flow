# Postgres contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [migration boundary](../src/migration-runner.ts)
- [tree identities](../src/schema/tree-nodes.ts)
- [membership](../src/schema/space-sharing.ts)
- [room storage](../src/schema/loro.ts)
- [retained drafts](../src/schema/drafts.ts)

## Migration chain and freeze

The runner applies `0000_baseline.sql` followed by every later file in
`meta/_journal.json`, reading all files from disk before taking the session advisory
lock. Under the lock, the installed `drizzle.__drizzle_migrations` rows must match a
prefix of the chain by SHA-256 hash; any mismatch or extra row is refused, never
repaired or wiped. All pending migrations of one run commit in a single transaction
with their ledger rows, so a failed release leaves the previous schema intact for
rollback; statements that cannot run inside a transaction are therefore forbidden.

`src/migrations/released.json` records each frozen release's migration hash, snapshot hash,
frozen custom SQL hashes, and `src/functions/*.sql` hashes; `pnpm check:migrations`
(part of `pnpm check`) rejects any edit to a frozen file, any mutation or removal of
releases already frozen on `origin/main`, any ungenerated diff, and any unacknowledged
row-loss statement in the unreleased tail (`DROP TABLE`, `DROP COLUMN`,
`ALTER COLUMN ... TYPE`, `SET NOT NULL`, or `ADD COLUMN ... NOT NULL` without a default).
When `APP_ENV=production`, `deploy-migrate` refuses to apply any migration not frozen in
`released.json`. Drizzle does not diff `src/functions/` or `src/schema/sql/`:

- Before the first freeze, `db:generate` rebuilds `0000_baseline.sql` from extensions,
  Drizzle DDL, `src/functions/*.sql`, and `src/schema/sql/baseline.sql`.
- After a freeze, `extensions.sql`, `baseline.sql`, and any earlier release's
  `<tag>.sql` are hash-frozen so edits or deletions there cannot be silently ignored
  or leave old triggers behind. New custom SQL (triggers, deferrable constraints,
  `DROP TRIGGER`, `DROP FUNCTION`, backfills, and `-- migration-lint:allow` lines)
  goes in `src/schema/sql/<nextTag>.sql`.
- `src/functions/*.sql` is diffed by SHA-256 against the last released entry: changed
  or added files are emitted into the unreleased tail (requiring `CREATE OR REPLACE
  FUNCTION` on edits so upgrades update in place), and removing a function file fails
  generation unless `src/schema/sql/<nextTag>.sql` contains an explicit `DROP FUNCTION`
  statement for it so a dropped function cannot silently survive on upgraded databases.
  The migration DB test rejects any non-allowlisted overloaded function in `public` so
  changed signatures must also drop the old signature explicitly.
- Generation uses deterministic snapshot UUIDs and `when` timestamps derived from the
  journal index so equivalent branches produce byte-identical files. Resolve schema
  conflicts then regenerate, never merge generated SQL.

## Schema contracts

- Trash is a tree record, not document deletion. Content purge releases bytes
  and history; it does not erase reference identity. A restored source wins
  over succession; previous locations track the same identity, not the
  successor created by Extract to Space.
- A Work starts with no drafts; Draft 1 is created on first need. `threads.draft_id` is a
  chat's write target: `NULL` is Auto-apply, a draft id names one of its Work's drafts; the FK
  does not depend on chat lineage. No Work has no drafts, so a No Work chat always has
  `draft_id IS NULL`. `turns.work_id` and `turns.draft_id` carry no FK so purging a draft or
  Work never touches history. Work counts sum their drafts' own counts. Soft-deleting a Work leaves drafts for
  restoration; only purge disposes of them. Restore other rows by the
  `deleted_by_work_id` marker, not by guessing from timestamps.
- Commit the command ledger row with the effect. It outlives the chat and
  project so replayed create cannot create twice. Adding a command kind
  does not require a change to a SQL enum.
- Snapshots have no FK so import can seed rooms before placement. Owner
  deletion triggers clean them up. Persist fork counts on save so Changes
  does not load rooms to count them. Pack schema versions only at the DB
  edge with the shared packer; bump the column default and regenerate.
- A stored object needs a MIME type; text documents do not. Export picks an
  output format, not a guessed MIME type for a purported original binary.
- Write descending index columns as `.desc().nullsFirst()`: Drizzle's bare `.desc()`
  emits `DESC NULLS LAST`, which a plain `ORDER BY x DESC` can't walk, so Postgres
  sorts instead.
- Search columns are stored generated columns built with `searchNormalizedSql`;
  block reads select `turnBlockReadColumns`, which leaves the second copy of the
  text out.
- Use typed comparators or an explicit cast for JS dates in raw SQL. JSON
  checks use `IS TRUE` so missing and JSON null don't pass via SQL unknown.
- The activity rollup is trigger-owned so no turn writer can leave it stale.
  Other thread rollups belong to the repositories and read model.
- Execution reports are immutable and scoped to a child execution. Read
  `payload::text` and parse once: driver-decoded JSONB strings can look like
  other JSON values, and SQL `NULL` is distinct from JSON null.
- Inverses append receipts; never rewrite the edit. A part names the room it
  landed in. A Live import can name its source draft without becoming a
  fork part. The turn's Redo pointer is just a command ID, never edit data.
- Observation source block IDs are inherited across chat forks without
  copying evidence. A row left by a crash isn't visible without a source
  block. Delete evidence by the recorded thread on permanent thread removal.
- Prompt bakes, bound Agent definitions and pinned MCP tools are immutable.
  A new epoch inserts a bake rather than changing a prior request; hiding a
  catalog entry must not drop already bound content.
- Write handles share one chat/document counter for text and tree changes so
  both inverses are ordered together.

## Boundaries and tests

This package has no ambient transaction. Server adapters join the server's
transaction store; a direct `db.transaction()` opens a different scope.

DB tests use the shared fixture helper so they cannot overwrite the dev auth
user. Focused resets derive FK closure from the catalog, lock consistently and
delete child-first. Don't use raw SELECT order to prove lifecycle ordering.

## Tree placement

A list owns its paths. A node ID belongs to exactly one list, from admission
through projection. Commit list and rows together through the tree list store.
Scratch lists are allocated on demand; lineage Scratch must not rely on a
thread FK. Attachments are documents plus finalized intake, not tree entries.
A waiting link is keyed by owner, mount and path, not a precreated folder.

## Space membership

Creation inserts the owner membership atomically; transfer changes both
memberships and the Space owner pointer in the same transaction. Personal
Space is a normal Space and list, not a second account tree.
