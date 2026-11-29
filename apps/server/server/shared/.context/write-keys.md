# Write keys

A write key serializes commits to one project's state or one account's own
files. It is a Postgres transaction advisory lock, not an authorization check.
Existing locks still apply during the experiment. Set `WRITE_KEYS=1` to
enable it; without the flag, the runner takes no write keys.

Pass the transaction's label and owner IDs to [the transaction runner](../drizzle-transaction.ts).
It queues in the process before opening a connection, then takes the whole
set in one ordered statement before the body runs. The process queue is
released on commit or rollback, before callbacks. To check Postgres alone,
run `WRITE_KEYS=1 WRITE_KEYS_NO_QUEUE=1 pnpm test:db`.

A nested call or savepoint shares its root's keys. If a call finds missing
keys, the runner rolls the root back and retries once with the enlarged set.
A separate root in the same call chain cannot take any write key while the
parent holds keys, even if the two sets do not overlap: another transaction
could hold the child's key while waiting for the parent's. Postgres can't
see that the parent is waiting for its child. Flush rooms before entering the
keyed transaction and do follow-up writes after commit. A plain chat send or Stop does not take the project's key.

Extract the measurements with
`pnpm exec bun tools/qa/summarize-write-keys.ts logs/dev.log`. The table
separates keyed and unkeyed attempts and reports wait and hold percentiles,
pool use, missing-key reruns, and Postgres deadlock and serialization errors.
