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

## Foreign token server check

One foreign upload ID (an `uploadToken` in the editor) watched by a holder that registered an
`UploadStatusCheck` (`registerStatusCheck`), while neither owned locally nor announced by peer
presence (`reportPeers`).

```mermaid
stateDiagram-v2
  [*] --> polling: watched foreign token, no local entry or peer presence
  polling --> polling: server says uploading (re-check in UPLOAD_HEARTBEAT_MS)
  polling --> polling: server says missing once (re-check in 2 s)
  polling --> polling: transient error (re-check in 5 s)
  polling --> stopped: 401, 403, or 404 (stays uploading, stops polling)
  polling --> finalized: server says finalized (editable client writes src and clears token)
  polling --> abandoned: server says expired (>UPLOAD_STALE_MS) or missing twice
  polling --> [*]: peer presence arrives, token leaves doc, or check unregistered
  stopped --> [*]: peer presence arrives, token leaves doc, or check unregistered
  finalized --> [*]: peer presence arrives, token leaves doc, or check unregistered
  abandoned --> [*]: peer presence arrives, token leaves doc, or check unregistered
```

- **Document is the source of truth on `finalized`:** when the server reports `finalized`, an
  editable editor writes `{ src: "asset:<documentId>", uploadToken: null }` without adding an undo
  step so all clients converge and the token leaves the document. A read-only viewer keeps showing
  "Uploading elsewhere…" until an editable client lands the write.
- **401/403/404** (e.g. a deleted or unowned project) stops polling without marking the token
  abandoned.
- **Peer presence arriving** clears any cached outcome and stops polling.
