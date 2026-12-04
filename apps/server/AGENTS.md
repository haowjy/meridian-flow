# @meridian/server

- Use [file policy](server/domains/file-policy/.context/CONTEXT.md) on document reads and
  writes. Space membership alone says nothing about archived Work or deleted files.
- Declare [write keys](server/shared/.context/write-keys.md) at the transaction
  boundary. Confirm the bound grants at the document write seam under those keys.
- Run independent reads with `Promise.all`, inside a transaction too. Work that
  outlives a transaction leaves it via `runAfterDrizzleCommit` or `runOutsideWrite`;
  other database work still running after it ends throws.
- Read the [server contracts](.context/CONTEXT.md) for auth, transport and builds;
  use the [DB isolation policy](server/test-support/AGENTS.md) for tests.
