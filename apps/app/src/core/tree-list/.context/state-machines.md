# Tree list state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [list connection](../tree-list-session.ts)
- [session ownership](../tree-list-registry.ts)
- [project list availability](../project-standings.ts)

## List connection

Each tab independently joins the room, using the
[connection that replays](../../../../../../.context/state-machines/connection-that-replays.md) pattern.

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
  waiting --> broken: a terminal or reset Join error ends the room
  synced --> broken: a terminal or reset room error
  offline --> broken: a terminal or reset Join error on rejoin
  unauthenticated --> broken: a terminal or reset Join error on rejoin
  denied --> [*]
  broken --> [*]
```

Waiting isn't evidence that a node is absent. A Join naming another list
replaces the copy because the old records name gone nodes. A still-unnamed
copy is not a different list: keep its pre-Join local writes and take the
server's list id. Broken keeps local records; only denied is final access loss.

## Removed document standing

A retained package deletion is not a purge or a Trash entry: close any open
main or side view of it and stop showing its room, while keeping its local copy
until purge so the exact tree or package action Undo can make the same
placement Live again; a fresh import has its own identity.

An attached Space or Your files is one of the project's trees while it is
attached. Detaching it moves its documents from in the tree to not in any list,
which closes their views the same way. Not in any list closes only a document
this tab saw in a tree, so a cold load never closes a tab it can't yet place.

```mermaid
stateDiagram-v2
  Live --> Deleted: package path removed
  Deleted --> Live: Undo returns the same placement
  Deleted --> Purged: retention ends
  Live --> Trash: ordinary path removed
  Trash --> Live: Restore or Undo
  Trash --> Purged: retention ends or Delete forever
```
