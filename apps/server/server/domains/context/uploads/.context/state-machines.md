# Upload intake state machine

## Start here

- [upload admission](../upload-intake.ts)
- [durable upload](../drizzle-upload-intake.ts)
- [upload identity](../upload-identity.ts)
- [chat ownership](../chat-upload-verifier.ts)

One chat attachment or source upload (`upload_intakes.state`). The database checks the
state value; intake guards enforce the transitions.

```mermaid
stateDiagram-v2
  [*] --> reserved: start reserves the address and idempotency key
  reserved --> object_stored: finish validates the uploaded object, then claims under the project key
  object_stored --> finalized: place file and commit its final path atomically
  reserved --> [*]: abandoned for 24 hours, row dropped by the sweep
  object_stored --> [*]: abandoned for 24 hours, row dropped by the sweep
  finalized --> [*]: unsent chat upload (no thread row) untouched for 24 hours, dropped and released by the sweep
```

- Placement and finalization commit together. Recording a chat attachment's path before
  seeding lets link binding read its address. A source upload gets its final path from
  tree replay. Both take the project key.
- An unsuccessful placement keeps the checked object for Retry. The sweep deletes bytes
  only after winning the row deletion; activity after candidate selection preserves both.

The app's [direct upload](../../../../../../app/src/core/uploads/.context/state-machines.md)
drives this machine from the browser.
