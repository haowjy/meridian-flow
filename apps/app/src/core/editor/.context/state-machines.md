# Editor session state machines

## Document session status

What one open document's connection to the server is doing (`DocumentSessionStatus` in
`document-session.ts`). Apart from `destroyed`, the status is not stored and stepped: it is
recomputed by `deriveStatus` from the facts below whenever one of them changes. To change it,
change the derivation. `detachTransport` removes the transport, so the derivation gives `detached`.

```mermaid
stateDiagram-v2
  [*] --> detached: session created, no transport
  detached --> syncing: transport attached
  syncing --> synced: connected and the server has synced
  synced --> offline: disconnected, a terminal close, or a sign-in lapse
  syncing --> offline: disconnected, a terminal close, or a sign-in lapse
  offline --> synced: the transport reconnects
  syncing --> detached: detachTransport
  synced --> detached: detachTransport
  offline --> detached: detachTransport
  access_lost --> detached: detachTransport
  syncing --> access_lost: unauthorized, or a reset
  synced --> access_lost: unauthorized, or a reset
  offline --> access_lost: unauthorized, or a reset
  state "access-lost" as access_lost
  detached --> destroyed: destroy
  syncing --> destroyed: destroy
  synced --> destroyed: destroy
  offline --> destroyed: destroy
  access_lost --> destroyed: destroy
  destroyed --> [*]
```

`deriveStatus` decides in this order:

1. No transport: `syncing` while one is being attached, else `detached`.
2. Transport `unauthorized` or `reset`: `access-lost`.
3. Local persistence not yet replayed: `syncing`.
4. Otherwise the transport's state and `synced` go through `syncStatusOf`
   (`core/transport/sync-status.ts`), the derivation the tree list uses too: `connected` after the
   first server sync is `synced`. Before that first sync, `connecting`, `disconnected` and
   `connected` are `syncing`; after it, `connecting` and `disconnected` are `offline`.
   `terminal` and `signed-out` are `offline` once local replay has finished.

- **The terminal checks come before the first-sync gate**. After a
  permanent denial the first sync never completes, and with the order reversed the document would
  show "syncing" forever.
- **`access-lost` comes before the local-persistence gate** (step 2 before 3), so the status alone
  says the room's access ended: callers read `status === "access-lost"`, never the transport's
  `unauthorized`.
- **Before first sync, `connecting` is `syncing`, not `offline`.** `offline` means edits are only being kept
  locally; the pill the writer sees is built on that difference
  ([sync status](../../../features/editor/.context/state-machines.md)).
- **`synced` does not mean the server has every local edit.** That is
  `serverHasLocalChanges`: true once the server has acknowledged every local update sent on
  this connection. A command waiting for sends does not need a connection for a room with no
  outstanding edits, once its local copy has loaded. Saved is later still: `hasUnsavedEdits` turns false only once the server's
  saved frame covers the copy, about 2 s after the last batch.
- **A detached session keeps its document.** `detachTransport` closes the socket and keeps the
  `RoomDocs`, local persistence and undo history; edits made meanwhile wait in the document until
  the next `attachTransport` syncs them. The session registry detaches a session it is keeping
  when no view wants its socket open and it has no unsaved edits
  (`detachUnwantedTransport`).
- `destroyed` is the one stored state: once set, `recomputeStatus` returns without deriving.
- The transport states are the [room connection](../../transport/.context/state-machines.md)'s.

## Session registry room

What the registry holds for one room of one document (`DocumentSessionRegistry` in
`document-session-registry-implementation.ts`). The registry keeps one entry per document:
its Live room and its fork rooms, one per draft. A room exists from `admit` until
`clearLocalCopy` or the account's `close`, and a lease names it. While a room has a session,
its slot holds the session, the copy it opened (key, incarnation, Web Lock hold) and one
`phase`.

```mermaid
stateDiagram-v2
  [*] --> none: admit
  none --> open: get, retain, or the stored-copy pass opening a copy to deliver it
  open --> grace: nothing retains it (for Live, no fork has a session); 3 s timer
  grace --> open: get, retain, or a restart (which starts the grace again if still unretained)
  grace --> holding: the timer fires, unretained, with unsaved edits the room can still take
  grace --> kept: the timer fires, unretained, saved, with Undo history in a room that takes writes
  grace --> none: the timer fires, unretained, otherwise
  holding --> kept: no longer must wait (settleDrainedRoom), with Undo history in a room that takes writes
  holding --> none: no longer must wait, otherwise; or 10 min connected without a save
  holding --> open: get, or retain
  kept --> holding: another tab's writes it must deliver (deliverTabWrites)
  kept --> none: the history empties, or more than 8 are kept and it changed least recently
  kept --> open: get, or retain
  open --> open: replaced
  grace --> open: replaced
  holding --> open: replaced
  kept --> open: replaced
  open --> none: clearLocalCopy or account close
  grace --> none: clearLocalCopy or account close
  holding --> none: clearLocalCopy or account close
  kept --> none: clearLocalCopy or account close
  none --> [*]: clearLocalCopy or account close
```

- **A stored copy that lags its saved mark is delivered** (`deliverStoredCopies`). A session
  lives only as long as the page: a hold in progress when the tab reloads, closes or crashes
  leaves its words only in the stored copy, and so does a hold that ends because its room ended
  or after 10 minutes connected without a save. The stored-copy pass reads each current copy no
  session has open, one at a time, for ops beyond its saved mark (`storedOpsBeyondMark`), and
  opens a session on each, a fork's Live room first. Nothing retains it, so it takes the usual
  path: grace, `holding` while its transport reconnects and sends, then `none` once saved. The
  account lifetime runs the pass each time it mounts signed in (`mount`), and
  sign-out's wait runs the same scan (`openStoredUnsent`). It opens nothing while the account is
  closing or after a sign-out was counted. A copy the pass can't read (a newer build's database,
  any IndexedDB error) is reported and skipped, and the scan goes on to the next; sign-out counts
  it as unsent and refuses. A permanent room refusal (document deleted, room `permission-denied`,
  `corrupt-update`) deletes the session's IndexedDB copy, even if a view retains the session,
  and the editor stops accepting typing. Nothing opens it again on app load, and sign-out
  waits for deletion at teardown instead of waiting for those edits to be saved. Any room whose
  transport has ended (`canDeliverUnsentEdits` false) is skipped by the sign-out wait. The sign-out scan rechecks the inventory after waiting for earlier teardowns
  so it doesn't reopen a copy deleted in the meantime. A `history-cutoff` takes the
  replacement path instead; that room can still take edits made against a fresh copy.
- **`none` after a retirement is not available until the destroy finishes.** `retire` and
  `retireRoom` take the session out of the slot and hand it to the teardown owner, which calls
  `destroy` at once. Until that finishes, `admit` and opening the room throw (`assertAvailable`)
  and sign-out's stored-copy pass skips the room. Only a replaced session waits for its
  editors to unbind first (`retireReplaced`).
- **One phase per slot, changed only by `enter`.** `enter` stops what the phase it leaves runs:
  the grace timer, the hold's subscription and 10-minute clock, the kept session's history
  subscription. A phase set any other way leaves a timer running that later retires a session
  someone holds again.
- **A fork slot opens only over its document's Live session.** `openCopy` reads the Live
  session from the same entry, and `DocumentSession` refuses a fork without one. `retain` opens
  a fork's Live room before the fork, and the Live room counts as retained while any fork of
  it has a session. When a fork retires, its Live room's grace is scheduled again.
- **Retirement goes forks first, then Live** (`retireDocument`), whether `clearLocalCopy` or
  the account's `close` calls it: a fork reads through Live's docs until they are freed. Each
  document's forks are handed to the teardown owner in the call itself; its Live session goes
  once they have finished. A Live replacement keeps the same order: each fork is rebuilt over
  the new Live session, and the old Live session retires only after the old forks have.
- **Replaced, from any phase.** A session that must drop undeliverable edits (`makeInert`, then
  `replaceRoom`) leaves the slot with its phase stopped. The new session enters `open`, then
  `grace` if nothing retains the room. Restarting after a permanent refusal also replaces
  the session once deletion finishes, so the new transport never sends the old session's words.
- **The account closing.** Aborting the account's signal makes `admit`, `whenSentAcknowledged`,
  `clearLocalCopy` and every call that takes a lease (`get`, `retain`,
  `restartUnavailableRoom`) refuse, and stops `deliverTabWrites`. A pending acknowledgement wait
  cannot send after the account closes. Sessions stay where they are
  until `close`, which the account lifetime calls after the abort, retires every document.
  `release` still runs. Retiring at the abort itself would destroy sessions during render on
  an account switch, where `beginClose` aborts, while editors still subscribe to them.
