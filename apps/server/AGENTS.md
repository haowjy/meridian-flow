# @meridian/server

Terms: [Flow glossary](../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [file authority](server/domains/file-policy/domain/policy.ts)
- [document write seam](server/domains/collab/composition.ts)
- [`confirmScopedEdits`](server/shared/edit-confirmation.ts)
- [`runAfterDrizzleCommit` and `runOutsideWrite`](server/shared/drizzle-transaction.ts)
- [write key ownership](server/shared/write-keys.ts)

- Use [file policy](server/domains/file-policy/.context/CONTEXT.md) on document reads and
  writes. Space membership alone says nothing about archived Work or deleted files.
- Declare [write keys](server/shared/.context/write-keys.md) at the transaction
  boundary. Confirm bound grants under those keys at the
  [document write seam](server/domains/collab/composition.ts) with
  [`confirmScopedEdits`](server/shared/edit-confirmation.ts).
- Run independent reads with `Promise.all`, inside a transaction too. Work that
  outlives a transaction leaves it via `runAfterDrizzleCommit` or `runOutsideWrite`;
  other database work still running after it ends throws.
- Read the [server contracts](.context/CONTEXT.md) for auth, transport and builds;
  use the [DB isolation policy](server/test-support/AGENTS.md) for tests.

Changing how Agent Save reaches a hosted chat? Run `pnpm test:probes agents-through-mars-on-the-stack` on an owned mock stack.
