# Upload intake state machine

One uploaded file, a chat attachment or a file that becomes a document, from a reserved
address to a file in Context (`upload_intakes.state`; `upload-intake.ts`,
`drizzle-upload-intake.ts`). The database checks
only that the value is one of the three; the order is enforced by the guards below.

```mermaid
stateDiagram-v2
  [*] --> reserved: start reserves the address and idempotency key
  reserved --> object_stored: finish validates the uploaded object, then claims under the project key
  object_stored --> finalized: place file and commit its final path atomically
  reserved --> [*]: abandoned for 24 hours, row dropped by the sweep
  object_stored --> [*]: abandoned for 24 hours, row dropped by the sweep
```

- **`object_stored` is a resting place, not an error.** When placing in Context fails, the row
  and the stored object stay, and the next `finish` continues from there. `start` and `finish`
  on a row already `object_stored` or `finalized` return what is there.
- **Placement and finalization commit together.** Only `object_stored` can become
  `finalized`. A source upload places its tree node before recording the final path; a chat
  attachment records the allocated path before seeding its document so link binding can read
  the address. Both take the project key; a second finish returns the committed placement.
- **Only source uploads enter Trash.** A chat attachment stays on the read-only mount
  and has no tree node. Purging its owning Work's chats releases the attachment content.
- The sweep for abandoned uploads deletes the row before it deletes the stored bytes, and only
  the sweep that deleted the row deletes them: a `finish` that touched the row in between
  keeps its bytes.

The same shape recurs in the app's [direct upload](../../../../../../app/src/core/uploads/.context/state-machines.md),
which drives this machine from the browser.
