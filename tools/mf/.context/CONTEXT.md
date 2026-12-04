# Debug CLI contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [commands](../src/main.ts)
- [account session](../src/core/session.ts)
- [room probe](../src/core/loro-socket.ts)
- [checkout port discovery](../../dev/lib/dev-ports.ts)

`./mf` calls the app APIs through the shared client; it doesn't inspect
Postgres or reproduce business rules. The scripted-wire tests verify the
CLI's requests, recovery and evidence, not the server's behavior.

## Architecture and contracts

- A domain success claim needs a contracts-validated answer or shared
  protocol evidence. Identity projections aren't full DTO validation.
  `api` prints arbitrary response data; its exit 0 means HTTP success only.
- `thread view` reads one snapshot. It can't recover local failure cards,
  live child state or unrequested reports. Neutral card keys aren't the
  copy the writer sees; provider error strings aren't a substitute.
- Keep text compact, structured output as one JSON object (NDJSON for
  streams) and diagnostics on stderr. Every live claim ends in a terminal
  result, including under `--fields`. Timeout and unproven need reasons.
  Admission-only success is not reply success.
- A tree mutation is proven by a second synced list seeing every record
  admitted, not by a transport ack. A new document can exist empty between
  its tree create and room write. `put --overwrite` deletes and creates a new
  identity, so report the prior ID and any failure after deletion. Draft
  reads use the same fork as the editor, including over absent Live.
- Mount aliases name the target list rather than another root in the local
  list. Through-mount read-only grants permit copying but not editing.
  Attachments have no tree node, so Copy looks them up by address.

## Following a run

- Shared sync decides when to read and uses a read before joining the stream.
  A frame can ask for a fresh read; it never proves message fate. Use one
  applied snapshot's turns and run record together. An already recovered
  reply wins over a pending usage block.
- Resolve an unanswered admission by its existing submission ID. Do not
  report a rejection or invent new identity without evidence. For Stop,
  hand-back and Send now, print the frozen replay body before sending.
  Replay it without a new read; a plain re-run is a new press.
- `tail --until-idle` proves idle from an applied read, not a quiet socket.
  Freeze its claim's turns at that read; newer frames cannot expand it.
  A relevant replay gap leaves the claim unproven unless an observed
  failure or cancellation already settles it.
- Keep the command deadline separate from the socket timers. A timeout
  proves nothing; report stale or unavailable read evidence. A short
  post-proof catch-up can observe more frames, never undo proof.
- `liveView` compares independently streamed status and own text against
  a read. If a read seeded or rewrote it, report not observed. It checks
  neither rendered UI nor the whole transcript and never changes the exit
  outcome.
- Exit, failure copy and replay details for a command are surfaced once by
  its owner. References use the shared message serializer, not a CLI
  approximation of TipTap; sequential lookups leave no requests behind
  when a lookup fails.

See [debug recipes](../../../docs/debugging.md) and the
[shared thread client](../../../packages/thread-client/.context/CONTEXT.md).
