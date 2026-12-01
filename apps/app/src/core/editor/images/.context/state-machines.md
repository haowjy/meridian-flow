# Peer pending-image slot state machine

One image node carrying a foreign `uploadToken` (not owned by this tab's `uploads` store), as
resolved by `ImageIngressExtension` and `pendingImageDecorations` (`ImageIngressExtension.ts`,
`pending-images.ts`). The server's intake lifecycle is in
[upload intake](../../../../../../server/server/domains/context/uploads/.context/state-machines.md).

```mermaid
stateDiagram-v2
  [*] --> elsewhere_presence: peer presence announces token
  [*] --> checking: token in doc, no peer presence, host has checkStatus
  [*] --> abandoned: token in doc, no peer presence, no checkStatus port
  elsewhere_presence --> checking: peer presence drops before src lands
  checking --> elsewhere_presence: peer presence arrives
  abandoned --> elsewhere_presence: peer presence arrives
  checking --> checking: server says uploading (re-check in 10s)
  checking --> checking: server says missing once (re-check in 2s)
  checking --> checking: transient error (re-check in 5s)
  checking --> finalized: server says finalized (renders asset:<documentId>)
  checking --> abandoned: server says expired (>25s without heartbeat) or missing twice
  elsewhere_presence --> [*]: doc clears uploadToken or node removed
  checking --> [*]: doc clears uploadToken or node removed
  finalized --> [*]: doc clears uploadToken or node removed
  abandoned --> [*]: writer clicks Remove or doc updates
```

- **Never infer abandonment from missing presence.** A foreign slot with an `uploadToken` renders
  "Uploading elsewhere…" until the server confirms `expired` (open intake untouched for >25 s
  without a sender heartbeat) or `missing` twice across the 2 s grace window (covering the window
  before a freshly inserted slot's `POST /upload` reaches the server).
- **Live uploads stay fresh via heartbeat.** `uploadContextFile` sends a heartbeat every 10 s while
  uploading; a closed, reloaded, or crashed tab stops heartbeating, so peers (and the reloaded tab
  itself) see `expired` and show Remove within ~25–35 s (while the server retains the intake row
  for 24 h so manual Retry stays available).
- **No check port:** an editor whose registered host has no `checkStatus` port (standalone/test
  views) falls back to `abandoned` when presence is absent instead of spinning indefinitely.
- **Non-retryable HTTP errors (401/403/404):** stop polling while staying in `checking`
  ("Uploading elsewhere…") until peer presence arrives or the document updates.
- **Tokenless empty slot (`src === ""` and `uploadToken === null`):** immediately abandoned with no
  server call.
