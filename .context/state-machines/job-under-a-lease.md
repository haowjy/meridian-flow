# A job worked under a lease

## Start here

- [run lease Quint model](../../apps/server/server/domains/runtime/spec/run-lease.qnt) (checked by `pnpm check:specs`; re-approve after reviewing transitions with `pnpm spec:approve run-lease`)
- [run claim and expiry](../../apps/server/server/domains/runtime/adapters/drizzle-run-claim.ts)
- [import claims and retries](../../apps/server/server/domains/import/adapters/drizzle-organize-queue.ts)
- [import reveal and settlement](../../apps/server/server/domains/import/domain/organize/organizer.ts)

Work that must be done by exactly one process at a time, and must survive that process dying.
The job's state is a durable row. The worker holds a lease on it: a token and an expiry in the
database's time. Nobody records that a worker died; its lease runs out.

```mermaid
stateDiagram-v2
  [*] --> waiting: the job exists and nobody holds it
  waiting --> held: a worker claims it, taking a token and an expiry
  held --> held: the worker renews, or records progress
  held --> waiting: the worker releases it, or the lease expires
  held --> done: the final write commits
  held --> failed: the attempts run out
  failed --> waiting: retried
  done --> [*]
```

The rules, and why:

- **Liveness is the lease, and only the lease.** There is no "running" flag to clear, so a
  crash cannot leave one set. Anything that shows the job being worked reads a live lease.
- **Every write a worker makes checks that it still holds the lease**: the token matches and
  the expiry has not passed, in the same statement or transaction as the write. A worker that
  stalled past its expiry and woke up would otherwise write over its successor.
- **The final step is one transaction with the job's last state change.** There is no state
  for "the work is done but the job does not say so".
- **Expiry is judged by the database's clock**, so two servers with different clocks agree on
  who holds the lease.
- **A job that kills every worker that touches it must stop being claimed.** The import counts
  claims that made no progress on the import row, not on the worker, and fails after five.
  The run lease keeps no such count: recovery settles an expired run before anything claims
  the thread again.

## Instances

| Machine | Lease lives on | Recovery |
|---|---|---|
| [Run lease and phase](../../apps/server/server/domains/runtime/.context/state-machines.md) | `thread_run_leases` | An expired run is settled before a new claim; no attempt count |
| [Import](../../apps/server/server/domains/import/.context/state-machines.md) | the `imports` row, while `organizing` | Five claims without progress fail the import |
| [Webhook delivery](../../apps/server/server/domains/mcp/.context/state-machines.md#webhook-delivery) | the `mcp_event_subscriptions` row: a token per claimed attempt, expiring when its retry is due | Each message gets five attempts; a sixth claim gives it up unsent. Outcome writes check the token only: a stale outcome nobody overtook is still true |
