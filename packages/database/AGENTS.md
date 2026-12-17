# @meridian/database

## Start here

- [migration boundary](src/migration-runner.ts)
- [tree identities](src/schema/tree-nodes.ts)
- [membership](src/schema/space-sharing.ts)
- [room storage](src/schema/loro.ts)
- [retained drafts](src/schema/drafts.ts)

The Drizzle schema, baseline SQL and Postgres connection factory. Domain persistence
and transaction propagation live in the server, not here.

## Before the first deploy with retained data

No stored data is kept until the first deploy with data worth keeping, so a schema
change never carries a backfill or a repair of old rows.

- There is one migration: `src/migrations/0000_baseline.sql`. Edit
  `src/schema/` and regenerate with `pnpm db:generate`; never edit generated SQL,
  its journal or snapshot by hand. SQL Drizzle cannot model lives in
  `src/schema/sql/`; reusable function definitions live in `src/functions/`.
  The generator includes both in the baseline.
- When parallel branches change the schema, resolve the schema files, discard
  conflicts in the three generated migration files, and run `pnpm db:generate`
  again. Do not combine migration SQL. A second generation must leave no diff.
- Run `pnpm db:reset` to wipe and rebuild this checkout's dev database.
  Clear this app origin's browser storage too: old IndexedDB state can restore
  documents from before the reset. Never use this command on another checkout or
  a deployment. Only the [opted-in staging deploy](../../docs/deploy/runbook.md#3-secrets-per-fly-app)
  can reset its own database on a baseline change.
- At the first deploy with data worth keeping, remove the staging reset and
  freeze the baseline. Restore append-only migration generation, history checks
  and populated-table migration lint before the next schema change. The
  deployment owner follows [the deployment transition](../../docs/deploy/README.md).

Identity is app-owned `public.users`, keyed by WorkOS `external_id`.
Provider-specific auth stays at the adapter and composition boundary.
Application repositories maintain rollups except for thread activity, which is
trigger-maintained.

Room storage, immutable receipts and other contracts:
[`.context/CONTEXT.md`](.context/CONTEXT.md).
