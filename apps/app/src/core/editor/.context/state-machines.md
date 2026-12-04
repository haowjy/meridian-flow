# Editor session state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [room binding](../document-session.ts)
- [session ownership](../document-session-registry-implementation.ts)
- [unsent work holds](../document-session-teardown-owner.ts)
- [Undo ownership](../editor-history.ts)
- [extension ordering](../extensions/meridian-extensions.ts)

## Document session status

The session derives connection status; only destroyed is stored.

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

Check terminal access before local persistence or sync, so a permanently denied
room doesn't spin forever. Connecting before first sync isn't an outage. Synced
isn't proof of receipt or saving; see [transport](../../transport/.context/CONTEXT.md).
Detaching keeps the docs, copy and Undo, not the socket.

## Session registry room

A room slot owns the session and copy hold from admission until retirement.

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

Deliver stored copies that exceed their saved mark after reload and at sign-out.
A copy that can't be read must not count as delivered. Retirement keeps the room
unavailable until destroy finishes; only replacements wait for editors to unbind.
Change phase through enter so old timers and subscriptions can't retire a newly
retained session. Retire forks before Live. On account close, abort admission
and delivery synchronously but defer destruction out of render; release still runs.
