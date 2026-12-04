# WebSocket handler state machines

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [composition root](../compose.ts)
- [thread socket](../ws-thread-handler.ts)
- [room socket](../loro-ws-handler.ts)
- [request authority](../auth-gate.ts)
- [model caret](../agent-presence.ts)

Two connection-local machines and one process-local agent caret per chat.

## Thread subscription, server half

One thread subscription on one WebSocket peer (`ThreadSubscriptionLease.phase` in
[`ws-thread-handler.ts`](../ws-thread-handler.ts)). The client half is the
[subscription in thread-client](../../../../../packages/thread-client/.context/state-machines.md).

```mermaid
stateDiagram-v2
  [*] --> pending: subscribe request passes authorization
  pending --> flushing: catch-up read and the subscribed frame sent
  flushing --> active: buffered events delivered
  active --> flushing: a live event arrives
  pending --> disposed: replay gap, read failure, newer request, unsubscribe, close, access lost
  flushing --> disposed: unsubscribe, replacement, close, send failure, access lost
  active --> disposed: unsubscribe, replacement, close, send failure, access lost
  disposed --> [*]
```

- Buffer catch-up arrivals, then deliver above the last sequence. An active subscription
  survives a failed replacement; a pending one can be superseded immediately.
- Access changes recheck surviving leases. Loss of membership also ends the catalog
  subscription and sends a hint to refresh the now-inaccessible Space.

## A joined `/ws/loro` room

One room a socket has joined on `/ws/loro` ([`loro-ws-handler.ts`](../loro-ws-handler.ts); its state is the socket's
`Joined` entry): a document's `live:<doc>` or `fork:<draft>:<doc>`, or a tree list's
`tree:project:<id>`, `tree:account:<id>`, `tree:work-scratch:<id>` or
`tree:lineage-scratch:<id>` (`loroRoomName` in contracts). One socket holds many rooms, and
a refusal or an end is a frame for that room, never a socket close.

```mermaid
stateDiagram-v2
  [*] --> joining: JoinRequest
  joining --> refused: JoinError (auth, permission, unknown room, deleted document, schema)
  joining --> joined: JoinResponseOk, then the catch-up batch, then batches held while joining
  joined --> joined: DocUpdate imported (or admitted, for a tree) and acked; another copy's batch forwarded
  joined --> ended: RoomError (access changed, document deleted, corrupt bytes, history cutoff, server error)
  joined --> [*]: Leave, or the socket closes
  refused --> [*]
  ended --> [*]
```

- Subscribe before taking the catch-up cut, then deliver held batches after Join.
- Document updates import as sent. Tree updates acknowledge committed admission and send
  the persisted list, including to the sender, through the commit notification path.
- Recheck access after registering invalidation keys, so a change between the first check
  and registration is not missed. Admission of an existing but denied owner is terminal;
  a missing placement or owner can still arrive. A changed list ID means a client must
  discard its old copy and join from scratch.
- An Ack is not a document save. A Join that asks for saved versions gets separate
  [saved frames](../../domains/collab/.context/websocket-concurrency.md), fragmentable like
  batches, not data appended to the Join response.

## An agent's caret

One chat's agent as a peer in the room it last wrote in ([`agent-presence.ts`](../agent-presence.ts), a `Chat` entry in
process memory), shown on every screen in that room through the presence relay
([`loro-presence.ts`](../loro-presence.ts), which holds the server's own entries while no socket is on the room and
re-sends them before peers time them out).

```mermaid
stateDiagram-v2
  [*] --> awake: a model request (orchestrator)
  awake --> awake: a model request; a committed write places, moves or clears the caret
  awake --> idle: the run settles with a caret (onRunSettled, a Stop included)
  awake --> [*]: the run settles with no caret; the chat or an ancestor is deleted; shutdown
  idle --> awake: a model request (cancels inactivity timer)
  idle --> [*]: 5 minutes pass without a request; the chat or an ancestor is deleted; shutdown
```

- Publish a caret only after its batch commits and reaches the room. Resolve its point
  on the merged room so concurrent typing can't move it inside the new text. Clear any
  old caret when the write leaves no textblock point; inverse commands leave it alone.
- One chat holds at most one room's caret. Stop settles rather than clearing it; deleting
  the chat or Work clears the stopped subtree on commit. The relay refreshes server entries
  even without a local socket; a dead process's entries time out on the tab.
