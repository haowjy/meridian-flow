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

`src/migrations/baseline.sha256` marks whether the baseline has been frozen (absent before
freeze, created once by `pnpm db:freeze`). Generation and CI checks follow which phase the
repository is in:

- **Before the one-time freeze (`baseline.sha256` absent):** There is one migration,
  `src/migrations/0000_baseline.sql`. Edit `src/schema/`, `src/functions/`, or
  `src/schema/sql/` (`extensions.sql`, `baseline.sql`) and run `pnpm db:generate`.
  Never edit generated SQL, snapshots, or the journal by hand. After a baseline
  change, reset this checkout's dev database with `pnpm db:reset` and clear this
  app origin's browser storage (old IndexedDB state can restore pre-reset documents).
- **After the one-time freeze (`baseline.sha256` present):** Every migration already on
  `origin/main` (SQL, snapshot, journal entry) and `baseline.sha256` are immutable;
  `pnpm check` rejects edits to them. Migrations added on your feature or integration
  branch stay editable and squashable until merge:
  - **Normal Drizzle schema change:** Edit `src/schema/` and run
    `pnpm db:generate --name <slug>`. In an interactive terminal, Drizzle prompts directly
    for renames vs. drop+add.
  - **Custom SQL (backfills, triggers, functions, deferrable constraints, `DROP TRIGGER` / `DROP FUNCTION`):**
    Run `pnpm db:generate --custom --name <slug>`, then write your SQL in the new
    `src/migrations/NNNN_<slug>.sql`. Interleave generated and `--custom` migrations freely
    in one PR (for example: add nullable column -> `--custom` `UPDATE` backfill -> set
    `NOT NULL` and drop old column). Use `CREATE OR REPLACE FUNCTION` when updating a
    function; changing a function's parameter signature creates a second overload in Postgres,
    so include `DROP FUNCTION public.<name>(<old args>)` in the same migration (the DB test
    suite fails on unexpected overloads).
  - **Non-TTY renames or drop+add on one table (AI agents / scripts):** `drizzle-kit`
    requires a TTY for rename prompts. Run `pnpm db:generate --manual --name <slug>` to
    update `meta/NNNN_snapshot.json` from `src/schema/` and create a stub `.sql` file
    listing the detected diff; write the exact `ALTER TABLE ... RENAME ...` or `DROP`+`ADD`
    SQL in that file and verify catalog parity with `pnpm test:db`. On live tables with
    rolling traffic, prefer expand/contract across PRs (add new + dual-write + backfill,
    switch reads, drop old later).
  - **Row-loss and breaking-change lint (branch migrations only):** `pnpm db:generate` and
    `pnpm check:migrations` fail on `DROP TABLE`, `DROP COLUMN` (including `DROP <col>`
    without `COLUMN`), `ALTER COLUMN ... TYPE`, `SET NOT NULL`, `ADD COLUMN ... NOT NULL`
    without a default, `RENAME TABLE`, and `RENAME COLUMN`. When `pnpm db:generate` hits
    this lint, it leaves the new `src/migrations/<tag>.sql` file on disk so you can edit it.
    When the change is intentional on populated tables (or after expand/contract), add a
    comment inside that migration file (at the top or above the statement) and re-run
    `pnpm check:migrations`:
    `-- migration-lint:allow <rule> <target> <reason>`
    (for example: `-- migration-lint:allow drop-column users.avatar_url replaced by profile_image`;
    rules: `drop-table <table>`, `drop-column <table>.<column>`,
    `alter-column-type <table>.<column>`, `set-not-null <table>.<column>`,
    `add-column-not-null <table>.<column>`, `rename-table <table>`,
    `rename-column <table>.<column>`).
  - **How many migrations a PR adds:** one by default. If you generated several intermediate
    migrations while iterating on a branch, run `pnpm db:squash --name <slug>` before
    merging to collapse them into one (or `pnpm db:squash --name <slug> --combine` to
    concatenate ordered custom/rename migrations into one file). Several migrations in one
    PR are fine when there is a reason, such as a data backfill between two schema steps.
  - **Apply locally:** Run `pnpm db:migrate` (or `pnpm db:reset` if your checkout already
    ran an earlier version of a branch migration you edited or squashed).
- **Parallel branches:** Pre-freeze, resolve conflicts in `src/schema/`, `src/functions/`,
  and `src/schema/sql/`, discard generated conflicts, and run `pnpm db:generate`.
  Post-freeze, keep your `src/schema/` changes, reset `src/migrations/` to `origin/main`
  (`git checkout origin/main -- packages/database/src/migrations`), and regenerate your
  branch migration with `pnpm db:generate --name <slug>`. If your branch also had custom
  SQL or manual rename files, save their SQL first and replay your branch steps
  (`db:generate`, `--custom`, `--manual`) in order on top of `origin/main`'s last entry.
  Never hand-merge `meta/_journal.json` or snapshot files.
- **One-time baseline freeze (at Fly staging's first live deploy):** Once the final
  pre-freeze baseline is on `main`, the owner resets staging's pre-freeze database once,
  runs `pnpm db:freeze`, commits `src/migrations/baseline.sha256` plus the removal of
  `src/functions/` and `src/schema/sql/` (`0000_baseline.sql` already contains them
  verbatim), merges that commit to `main`, and deploys the frozen image. Once frozen,
  every migration merged to `main` is immutable and deployable to both staging and
  production (`APP_ENV=production` refuses to migrate until `baseline.sha256` exists).
  Never run `pnpm db:reset` on another checkout or a deployment. See
  [the deployment runbook](../../docs/deploy/runbook.md).

Identity is app-owned `public.users`, keyed by WorkOS `external_id`.
Provider-specific auth stays at the adapter and composition boundary.
Application repositories maintain rollups except for thread activity, which is
trigger-maintained.

Room storage, immutable receipts and other contracts:
[`.context/CONTEXT.md`](.context/CONTEXT.md).
