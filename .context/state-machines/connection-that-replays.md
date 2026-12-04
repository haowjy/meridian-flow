# A connection that replays

## Start here

- [socket lifetime](../../packages/thread-client/src/socket/socket-lifecycle.ts)
- [resume and catch-up](../../packages/thread-client/src/socket/ws-thread-subscription.ts)
- [hold live events during replay](../../apps/server/server/lib/ws-thread-handler.ts)
- [room version exchange](../../apps/server/server/lib/loro-ws-handler.ts)

A stream of ordered events over a connection that can drop. Two machines sit on top of each
other: the connection, and each subscription on it. Opening the connection does not make a
subscription current; replaying what it missed does.

```mermaid
stateDiagram-v2
  [*] --> disconnected
  disconnected --> connecting: something wants the connection
  connecting --> connected: the handshake finishes
  connecting --> backing_off: it fails
  connected --> backing_off: it drops
  backing_off --> connecting: the retry timer fires
  connected --> ended: a close that must not be retried
  backing_off --> ended: a close that must not be retried
  state "backing off" as backing_off
  ended --> [*]

  state connected {
    [*] --> catching_up: subscribe, with the last sequence seen
    catching_up --> live: the replay is delivered, then anything held meanwhile
    live --> catching_up: a gap is found
    state "catching up" as catching_up
  }
```

The rules, and why:

- **Connected means the handshake finished**, not that the socket opened. The retry count
  resets there, so a server that accepts and then drops connections is still backed off from.
- **Events that arrive during catch-up are held**, then delivered after the replay, in
  sequence order, skipping what the replay already covered. Delivering them as they arrive
  shows events out of order.
- **The client names its position; the server replays from it.** When the server no longer has
  that far back, it says so (a gap) and the client reloads its snapshot instead of pretending
  the stream is whole.
- **Some closes are final.** A close code that means "not allowed" or "this room is over" ends
  the machine; retrying it forever hides the real state from the writer.
- **Events from an old connection are ignored.** Each connection has a generation, and a late
  event from the previous one must not tear down the current one.

## Instances

The thread socket and its subscription are the whole pattern. The others have part of it, as
the notes say.

| Machine | Side | Notes |
|---|---|---|
| [Thread socket](../../packages/thread-client/.context/state-machines.md) | Client | The connection half |
| [Thread subscription, client half](../../packages/thread-client/.context/state-machines.md) | Client | The subscription half |
| [Thread subscription, server half](../../apps/server/server/lib/.context/state-machines.md) | Server | Buffers live events while it reads the replay |
| [Document session status](../../apps/app/src/core/editor/.context/state-machines.md) | Client | Computed from the same connection states. There is no replay: the Join's version exchange brings the document up to date |
| [Tree list connection](../../apps/app/src/core/tree-list/.context/state-machines.md) | Client | The connection only, as for a document; reconnecting levels the copy and the server by the Join's version exchange, and a copy of another list (`extra` names the list) is dropped and joins again from nothing |
| [A joined `/ws/loro` room](../../apps/server/server/lib/.context/state-machines.md) | Server | The handshake only: subscribed before the Join's catch-up, with what it hears meanwhile held and sent after the answer |
| [Server feed](../../apps/app/src/features/debug/.context/state-machines.md) | Client | The connection only: the browser's `EventSource` reconnects, and nothing is replayed |
