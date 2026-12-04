# Upload store state machine

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [upload token state](../upload-store.ts)
- [image upload caller](../../editor/images/image-workflow.ts)
- [composer upload boundary](../../../features/chat/composer/chat-upload-port.ts)

See also the [server upload intake](../../../../../server/server/domains/context/uploads/.context/state-machines.md).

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

Begin before inserting the node, so it can read its entry on first paint.
An entry no mounted text holds stops sending after a grace period; keep the
file for a bounded time so Undo can retry it. Reload loses in-memory uploads;
the server sweeps abandoned reservations. A terminal refusal isn't retryable.

## Foreign token server check

Presence and local entries outrank a server poll for a foreign token.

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

Only an editable editor lands a finalized token, without a new Undo step.
A read-only viewer waits until the document carries that write. A failed
permission or lookup response can stop polling without proving abandonment.
