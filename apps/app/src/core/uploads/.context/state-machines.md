# Upload store state machine

One file being sent from the editor or the composer (`UploadState` in `upload-store.ts`). The
text gets an image or file node as soon as the upload begins, and the node draws from this
entry while the upload is unfinished. Success deletes the entry, and the node then shows the
uploaded file. The server's side of the same upload is the
[upload intake](../../../../../server/server/domains/context/uploads/.context/state-machines.md).

```mermaid
stateDiagram-v2
  [*] --> uploading: begin, before the node enters the text
  [*] --> failed: refuse, a file rejected before any byte left
  uploading --> failed: the send fails, or the writer stops it
  failed --> uploading: retry, same id, only when retryable
  uploading --> [*]: the send succeeds
  uploading --> [*]: discard
  failed --> [*]: discard
```

- **`begin` runs before the node is inserted**, so a node never draws without an entry behind
  it.
- **A refusal cannot be retried**: a file refused before sending, or a send that fails with
  `UploadRefusedError` (too large, a name the server won't take), leaves its entry with no
  `run`. `failed.retryable` is false then, `retry` does nothing, and every surface offers only
  removal. Other failures (the network, the server, a stop) keep `run` and offer Retry.
- **An entry belongs to a holder** (the surface that sent it). `discardHeld` drops all of a
  holder's entries at once, when the Composer unmounts. Separately, an entry no mounted surface's
  text holds any more stops sending after `GRACE_MS` (10 s) and keeps its file, so an undo can
  retry it; a stopped or failed entry that stays out of sight is let go after `KEPT_MS` (10 min).
- The store is module memory. A reload forgets every unfinished upload; the abandoned sweep on
  the server cleans up what they reserved.
