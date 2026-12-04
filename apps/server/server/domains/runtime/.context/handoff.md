# Handoff brief

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [brief lifetime](../handoff/brief-service.ts)
- [seeding](../handoff/seed.ts)
- [status projection](../adapters/drizzle-handoff-status-reader.ts)

The brief is detached seed work, not a run or inbox item.

## Claim and seed lifecycle

Look up the destination or retry seed by its original ID before trying the claim, so replay can succeed while a brief is still running.

Stop settles the seed without cancelling a destination run or taking queued messages; the worker checks for remote Stop on its five-second status poll.

Use the destination's ordinary run claim without a lease to serialize
creation, brief work and Retry. Transfer it only after the new thread and
pending seed commit; rollback releases it. Keep it through seed settlement
so a wake cannot answer before the brief lands. On release use the ordinary
queue wake, not a handoff gate.

Bill the destination. Paid usage commits independently of seed publication
and survives claim loss or Stop. Only Stop settles the pending seed
cancelled; shutdown or claim loss leaves it to orphan repair. A retry uses a
new seed; it doesn't rerun the failed one.

## Projection and lineage

A pending seed may display activity without a running turn ID or lease.
Record the source and cutoff without copying source history. A writer
message at the cutoff is open, not answered by the brief. Handoff starts
a new lineage and No Work Scratch but retains source provenance; advertise
the source history tool only when held at the recorded boundary.
