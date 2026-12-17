# @meridian/database

## Start here

- [migration boundary](src/migration-runner.ts)
- [tree identities](src/schema/tree-nodes.ts)
- [membership](src/schema/space-sharing.ts)
- [room storage](src/schema/loro.ts)
- [retained drafts](src/schema/drafts.ts)

The Drizzle schema, baseline SQL and Postgres connection factory. Domain persistence
and transaction propagation live in the server, not here.

## Changing the schema

`src/migrations/released.json` records which migrations are frozen (released to a
database whose data is kept). Generation and CI checks behave according to whether
`released` is empty:

- **Before the first freeze (`released` is empty):** There is one migration,
  `src/migrations/0000_baseline.sql`. Edit `src/schema/`, `src/functions/`, or
  `src/schema/sql/` (`extensions.sql`, `baseline.sql`) and run `pnpm db:generate`.
  Never edit generated SQL, snapshots, or the journal by hand. After a baseline
  change, reset this checkout's dev database with `pnpm db:reset` and clear this
  app origin's browser storage (old IndexedDB state can restore pre-reset documents).
- **After a freeze (`released` is non-empty):** Released migrations, their snapshots,
  and their custom SQL files (`extensions.sql`, `baseline.sql`, and any prior
  `<tag>.sql` in `src/schema/sql/`) are immutable; `pnpm check` rejects edits to them.
  Each upcoming release has one unreleased tail migration (`0001_release.sql`, etc.),
  which `pnpm db:generate` regenerates freely from the last released snapshot until
  that release ships:
  - Edit `src/schema/` for tables, columns, indexes, and constraints. Don't rename a
    table or column, or drop one and add another on the same table, in one release:
    drizzle-kit would have to ask which it was, and generation fails. Add the new one
    in this release and drop the old one in a later release.
  - Edit `src/functions/*.sql` using `CREATE OR REPLACE FUNCTION` so upgrades update
    functions in place. Changing a function's parameter signature creates a second
    overload in Postgres, so add an explicit `DROP FUNCTION public.<name>(<old args>)`
    in `src/schema/sql/<nextTag>.sql` (the DB test suite fails if any function in
    `public` has multiple versions unless allowlisted). Deleting a function file also
    requires an explicit `DROP FUNCTION` statement in `src/schema/sql/<nextTag>.sql`.
  - Put triggers, deferrable constraints, storage settings, `DROP TRIGGER`/`DROP FUNCTION`,
    or data SQL in `src/schema/sql/<nextTag>.sql` (where `<nextTag>` is the next
    release tag, e.g. `0001_release`).
  - **Row-loss lint (unreleased tail only):** `pnpm db:generate` and `pnpm check:migrations`
    fail on `DROP TABLE`, `DROP COLUMN`, `ALTER COLUMN ... TYPE`, `SET NOT NULL`, and
    `ADD COLUMN ... NOT NULL` without a default. When a change is intentional on populated
    production tables, acknowledge each statement in `src/schema/sql/<nextTag>.sql`:
    `-- migration-lint:allow <rule> <target> <reason>` (rules: `drop-table <table>`,
    `drop-column <table>.<column>`, `alter-column-type <table>.<column>`,
    `set-not-null <table>.<column>`, `add-column-not-null <table>.<column>`).
  - Run `pnpm db:generate`, then `pnpm db:migrate` (or `pnpm db:reset` if your local
    dev database already ran an earlier version of the same unreleased tail).
- **How many migrations a change adds:** usually one. A PR or integration branch that
  changes the schema should end with a single migration, squashed before it merges, so
  the history a release ships is short and readable; several are fine when there's a
  reason, such as a data backfill that has to run between two schema steps. Generation
  already gives this by default: every unreleased schema change, from every merged PR,
  is regenerated into the one tail migration, so squashing is automatic until
  `pnpm db:freeze`. Released migrations can't be regenerated or squashed. Generation
  can't yet split one release into several migrations, and a release's custom SQL runs
  after its generated DDL; until that exists, put a step that must follow a backfill in
  the next release.
- **Parallel branches:** Resolve conflicts in `src/schema/`, `src/functions/`, and
  `src/schema/sql/`, discard conflicts in generated migration files, and run
  `pnpm db:generate`. Never hand-merge generated SQL. A second `pnpm db:generate`
  must leave no diff.
- **Freezing a release (operator, at release time):** Run `pnpm db:freeze` and commit
  `src/migrations/released.json` before deploying to production (`APP_ENV=production`
  refuses to apply any migration not frozen in `released.json`). Never run
  `pnpm db:reset` on another checkout or a deployment; deployments never reset
  automatically. See [the deployment runbook](../../docs/deploy/runbook.md).

Identity is app-owned `public.users`, keyed by WorkOS `external_id`.
Provider-specific auth stays at the adapter and composition boundary.
Application repositories maintain rollups except for thread activity, which is
trigger-maintained.

Room storage, immutable receipts and other contracts:
[`.context/CONTEXT.md`](.context/CONTEXT.md).
