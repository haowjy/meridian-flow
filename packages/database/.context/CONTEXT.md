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

`src/migrations/baseline.sha256` is the one-time freeze switch (two standard `shasum -a 256`
lines for `0000_baseline.sql` and `meta/0000_snapshot.json`; absent pre-freeze). When
`APP_ENV=production`, `deploy-migrate` refuses to run until `baseline.sha256` is present and
matches `0000_baseline.sql` and `meta/0000_snapshot.json`:

- Before the freeze, `pnpm db:generate` deterministically rebuilds `0000_baseline.sql` from
  `src/schema/sql/extensions.sql`, Drizzle DDL, `src/functions/*.sql`, and
  `src/schema/sql/baseline.sql`.
- `pnpm db:freeze` writes `baseline.sha256` and deletes `src/functions/` and `src/schema/sql/`
  (`0000_baseline.sql` already contains their verbatim SQL), leaving `src/migrations/` as the
  single history so no stale shadow files linger after later migrations update functions or
  triggers.
- After the freeze, immutability starts at merge to `main`: `pnpm check:migrations` reads
  `origin/main` via git (failing closed if `origin/main` is absent) and verifies that
  `baseline.sha256` and every merged `.sql` and snapshot file are byte-for-byte unchanged,
  and that `meta/_journal.json`'s leading entries (`0..N-1`) match `origin/main` structurally
  while allowing new entries appended after them. It also checks journal monotonicity and
  linear snapshot `prevId` links, verifies in-memory schema-to-snapshot parity via
  `drizzle-kit/api`'s `generateDrizzleJson` (no TTY, no rename prompts), and lints branch
  migrations ahead of `origin/main` for row-loss and rename statements unless acknowledged
  inline with `-- migration-lint:allow <rule> <target> <reason>`.
- `tools/dev/lib/migration-runner.db.test.ts` proves Postgres catalog parity between running
  the migration chain and a fresh Drizzle schema install across columns, enum labels and sort
  order (`pg_enum`), indexes, and constraints (stripping `DEFERRABLE`/`INITIALLY DEFERRED`
  flags that Drizzle cannot express); triggers, functions, and table options (`fillfactor`)
  sit outside Drizzle's TS schema and are checked by the upgraded-vs-fresh catalog test plus
  `assertNoUnexpectedFunctionOverloads`.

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
