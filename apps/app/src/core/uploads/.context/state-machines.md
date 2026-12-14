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
An entry no watcher holds stops sending after a grace period; keep the
file for a bounded time so Undo can retry it. For chat composers,
`ComposerSessionDraft` owns one watcher under `draft.key` covering all draft
slots (`current`, `activeEdit`, `parked`), so uploads survive composer unmounts
when switching chats or closing a pane and stop once no slot references them.
Reload loses in-memory uploads; the server sweeps abandoned reservations. A
terminal refusal isn't retryable.

## Foreign token server check

Presence and local entries outrank a server poll for a foreign token or a
reloaded chat upload pill.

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
  finalized --> [*]: peer presence arrives, or no watched text holds the token
  abandoned --> [*]: peer presence arrives, or no watched text holds the token
```

For inline images, only an editable editor lands a finalized token, without a
new Undo step; a read-only viewer waits until the document carries that write.
For chat uploads, `uploads.of` and composer attachment tiles surface `polling`
as uploading and `abandoned` as a non-retryable failed upload so a reloaded
unfinished pill never looks ready. A failed permission or lookup response can
stop polling without proving abandonment. A decided outcome, including a local
send that finished, outlives its check while any watched text holds the token,
so a remounted composer doesn't poll a finished file again.
