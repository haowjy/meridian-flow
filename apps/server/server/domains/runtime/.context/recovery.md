# Runtime recovery

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [command repair](../loop/lifecycle/command-recovery.ts)
- [lease ownership](../adapters/drizzle-run-claim.ts)
- [child report repair](../spawn/orphan-report-repair.ts)
- [handoff recovery](../handoff/brief-service.ts)

See [process death](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#process-death-ends-in-flight-turns).

## Placeholder and run repair

Take the session claim to prove the old owner is gone; expiry alone cannot.
Repair and retire the exact bound turn and adopted receipt under the chat
lock before replacing the lease. Don't retire unadopted input. A crashed
child reports a failure once, not a restart for the same message.

Every assistant finalizer recovers missing command outcomes in the
finalizer's own transaction; a second connection could wait on the thread
lock it already holds. Identify results by response and call ID, not call
ID alone. An unresolved external call lists its recorded dispatches without
resending. Live result and transcript writes check the owned lease under
the same lock, so a process that lost it cannot overwrite recovery.

## Lease settlement

Release only the same execution and holder with an empty selector and
receipt. A sweep candidate could otherwise have become a newer run's
orphan. Paid debits survive publication failure; process-local holds and
usage that never reached debit cannot be reconstructed. Open questions
survive restart; stale-execution repair cancels only pending questions.

## Handoff and process lanes

Recover a pending handoff seed through the ordinary placeholder sweep and
destination claim. Never relaunch the brief. Shut down through the bounded
tracker; Nitro dev can end its worker without that drain, leaving repair
to restart.
