# Tree list state machines

## List connection

A tab's view of one list's connection (`RoomSyncStatus` in `core/transport/sync-status.ts`, mapped from the
room transport's state). Every tab joins the list's room on `/ws/loro` itself. It has the shape of
[a connection that replays](../../../../../../.context/state-machines/connection-that-replays.md)
with the Join exchange in place of a replay: each Join sends what the server lacks and receives
what the copy lacks, so reconnecting brings the copy and the server level.

```mermaid
stateDiagram-v2
  [*] --> waiting: the session opens
  waiting --> synced: the Join's catch-up is handed to the copy
  synced --> offline: the socket closes
  offline --> synced: it rejoins
  waiting --> waiting: document-unknown Join error, retry
  offline --> offline: document-unknown Join error, retry
  waiting --> denied: a permission-denied Join error
  offline --> denied: permission-denied on rejoin
  unauthenticated --> denied: permission-denied on rejoin
  waiting --> unauthenticated: close 4401
  synced --> unauthenticated: close 4401
  offline --> unauthenticated: close 4401
  unauthenticated --> synced: it rejoins and has caught up
  unauthenticated --> waiting: first Join accepted, catch-up not yet in
  waiting --> broken: a bad-auth or account-changed Join error ends the room
  synced --> broken: the server ended the room (a corrupt update)
  offline --> broken: a terminal Join error on rejoin
  unauthenticated --> broken: a terminal Join error on rejoin
  denied --> [*]
  broken --> [*]
```

- `waiting` lasts until the first Join of this session and its catch-up batch are in, however
  much the stored copy holds: a copy that has not caught up is not proof that a node is absent.
  The session reads the transport's `synced`; it keeps no rule of its own.
- `JoinResponseOk.extra` names the list (`LoroJoinExtra.list`). A stored copy of another list (a
  reset database, a recreated account list) is replaced by an empty one, which carries nothing:
  its records name nodes that are gone. The old copy's doc is freed when the session closes. A
  copy that has never joined (no list id stored) is not another list's: it holds only what this
  browser wrote to this list before its first Join, such as a file made while its new project's
  create was still on its way, so it takes the list's id and keeps its records, which the Join
  then sends. Replacing it lost such a file: the server never had it, and its page said "This
  destination is unavailable".
- `broken` keeps the copy and the writer's records on the device; nothing connects again.
- `denied` is final, and the project's list observer reads it as every document in the list gone.
  If access is denied, the server answers `permission-denied`. A list owner can be visible in
  the browser before its create lands (a Space, Work, or chat just created here). A list whose
  owner has no row yet answers `document-unknown` and retries. A fresh session stays
  `waiting` unless it is still signed out; one that has synced keeps its offline copy.

