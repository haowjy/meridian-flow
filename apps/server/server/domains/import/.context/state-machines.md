# Import state machines

The organizer reveals the tree only once; see the [transaction contract](CONTEXT.md) and the [app import machine](../../../../../app/src/features/import/.context/state-machines.md).

## Import

```mermaid
stateDiagram-v2
  [*] --> uploading: created with entries still awaiting bytes
  [*] --> organizing: created with nothing awaiting
  uploading --> organizing: no entry remains awaiting
  organizing --> finishing: reveal commits
  finishing --> finished: projections, comments, and tracked-changes drafts complete
  organizing --> failed: five claims without progress
  finishing --> failed: five claims without progress
  failed --> organizing: Retry before reveal
  failed --> finishing: Retry after reveal
  uploading --> cancelled: Stop, expiry after 7 days, or project deletion
  organizing --> cancelled: Stop or project deletion
  finishing --> cancelled: project deletion
  failed --> cancelled: Stop before reveal, expiry after 7 days, or project deletion
  finished --> cancelled: project deletion
  cancelled --> [*]
```

Reveal commits the tree and moves the import to `finishing` while holding the lease; Stop loses once `revealedAt` is set. `finishing` runs idempotently outside the reveal transaction (refreshing projections, attaching imported comments, creating Flow comments from `.docx`, and writing `.docx` tracked changes to the active Work's lowest-numbered draft, creating Draft 1 when it has none) and is retried by the organize queue on failure before transitioning to `finished`. Failed is retryable, not terminal. Acknowledgement is not a state. Recheck the token and state under the lock on every organizer write so a replaced lease cannot write over its successor. See [job under a lease](../../../../../../.context/state-machines/job-under-a-lease.md).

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
