# Import state machines

## Start here

- [upload admission](../domain/receive-admission.ts)
- [upload settlement](../domain/upload-service.ts)
- [organize boundary](../domain/organize/organizer.ts)
- [durable state](../adapters/drizzle-import-repository.ts)
- [cleanup](../domain/maintenance-policy.ts)

The organizer reveals the tree only once; see the [transaction contract](CONTEXT.md) and the [app import machine](../../../../../app/src/features/import/.context/state-machines.md).

## Import

```mermaid
stateDiagram-v2
  [*] --> uploading: created with entries still awaiting bytes
  [*] --> organizing: created with nothing awaiting
  uploading --> organizing: no entry remains awaiting
  organizing --> finished: reveal commits
  organizing --> failed: five claims without progress
  failed --> organizing: Retry
  uploading --> cancelled: Stop, expiry after 7 days, or project deletion
  organizing --> cancelled: Stop or project deletion
  failed --> cancelled: Stop, expiry after 7 days, or project deletion
  finished --> cancelled: project deletion
  cancelled --> [*]
```

Finish and reveal commit together; Stop loses after reveal and otherwise returns before sweeping. Failed is retryable, not terminal. Acknowledgement is not a state. Recheck the token and state under the lock on every organizer write so a replaced lease cannot write over its successor. See [job under a lease](../../../../../../.context/state-machines/job-under-a-lease.md).

## Import entry

```mermaid
stateDiagram-v2
  [*] --> awaiting: selected
  [*] --> received: image derived from a DOCX
  awaiting --> received: bytes received
  awaiting --> skipped: unreadable or not found on the device
  awaiting --> failed: too large
  received --> prepared: converted and its text written
  received --> failed: upload lost
  prepared --> organized: revealed with the import
  organized --> [*]
  skipped --> [*]
  failed --> [*]
```

Admission checks the source state so a late receipt cannot overwrite organized work. Prepared text is seeded but cannot be read by identity before reveal.
