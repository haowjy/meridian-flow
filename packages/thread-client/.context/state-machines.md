# thread-client state machines

## Start here

- [socket lifetime](../src/socket/socket-lifecycle.ts)
- [subscription catch-up](../src/socket/ws-thread-subscription.ts)
- [Stop and hand-back](../src/hand-back/operation.ts)
- [run projection](../src/run-state/run-state-view.ts)
- [message references](../src/message/occurrences.ts)

Used by the app and `./mf`. See [shared contracts](CONTEXT.md).

## Thread socket

One shared WebSocket and its protocol handshake (`SocketLifecycleController` in
[`src/socket/socket-lifecycle.ts`](../src/socket/socket-lifecycle.ts)). It keeps a private phase and publishes a `ConnectionState`
([`src/socket/thread-transport.ts`](../src/socket/thread-transport.ts)) to subscribers.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> connecting: ensureConnected, or the retry timer fires
  connecting --> awaiting_connected: native open
  awaiting_connected --> connected: the server's connected frame
  connecting --> idle: close
  awaiting_connected --> idle: close, or handshake timeout
  connected --> idle: close, ping timeout, reconnectNow, teardown
  connecting --> terminal: terminal close
  awaiting_connected --> terminal: terminal close
  connected --> terminal: terminal close
  terminal --> idle: teardown
  state "awaiting-connected" as awaiting_connected
```

Reset backoff at protocol readiness, not native open. Fence effects from
old socket generations. Once fast retries run out, use slow retries rather
than treating a transient close as terminal. Only the app's document
transport publishes `reset` or `unauthorized`.

The pattern, and its other instances:
[a connection that replays](../../../.context/state-machines/connection-that-replays.md).

## Thread subscription

One thread's subscription on that socket (`ThreadSubscription` in
[`src/socket/ws-thread-subscription.ts`](../src/socket/ws-thread-subscription.ts)). There is no status field: the state is the
combination of `lease`, `request`, `retry.timer` and `unavailable` (the failure that makes a
subscription unavailable rather than waiting).

```mermaid
stateDiagram-v2
  [*] --> requested: first handler joins
  requested --> leased: matching subscribed frame
  requested --> retrying: timeout or a retryable error
  requested --> unavailable: an error that must not be retried
  retrying --> requested: the retry timer fires, or the socket connects
  leased --> requested: gap frame, reconnect, or a handler joins behind the position
  leased --> waiting: connection lost
  requested --> waiting: connection lost
  retrying --> waiting: connection lost
  waiting --> requested: the socket connects
  requested --> unavailable: the connection becomes unavailable
  retrying --> unavailable: the connection becomes unavailable
  leased --> unavailable: the connection becomes unavailable
  waiting --> unavailable: the connection becomes unavailable
  unavailable --> requested: the socket connects, or a handler joins while connected
  unavailable --> waiting: disconnect
  unavailable --> [*]: last handler leaves
  leased --> [*]: last handler leaves
  requested --> [*]: last handler leaves
```

- **One request per thread at a time.** A newer request supersedes the older one; the older
  one's catch-up may still add frames, but it can no longer settle the subscription.
- **Catch-up and held frames are merged by sequence** before anything live reaches a handler
  that was waiting. A handler that receives a live frame ahead of its replay shows the reply
  out of order.
- Leaving stops that handler's callbacks at once, before the unsubscribe frame is sent.
- A handler joining while disconnected waits without sending. A terminal connection failure marks
  every subscription unavailable; disconnecting clears that failure. A later matching subscribed
  frame clears a subscription's own refusal.

## Hand-back and Stop commands

A hand-back returns queued messages' words to the message box; Stop does the same and ends
the run. This machine is one such command (`HandBackOutcome`, `UnresolvedStatus` in
[`src/hand-back/operation.ts`](../src/hand-back/operation.ts)). The command is saved to the host's store before it is posted.

```mermaid
stateDiagram-v2
  [*] --> posting: the command is saved, then posted
  [*] --> unsaved: the store refused it, nothing was sent
  posting --> confirmed: the server answered, and the returned messages were written to the host's store
  posting --> unwritten: the server answered, and the local write failed
  posting --> refused: a definite 4xx
  posting --> ambiguous: no answer, the server may have acted
  ambiguous --> posting: retry or resume replays the same request
  unwritten --> posting: retry or resume
  unsaved --> posting: retry
  refused --> [*]: dismissed
  confirmed --> [*]
```

- **`ambiguous` keeps the command and replays it exactly.** Treating a lost response as a
  failure drops a command the server may have carried out, and the writer's messages with it.
- **`refused` drops the command but keeps the card** until the writer dismisses it.
- An unresolved entry is retired without an answer once the run state shows the Stop no longer
  matters.

Only the tab that pressed Stop shows `stopping`: it combines the
confirmed cancellation with the execution still named by the shared record.

The pattern:
[a command that may have landed](../../../.context/state-machines/command-that-may-have-landed.md).

## Run state

`RunStateView` ([`src/run-state/run-state-view.ts`](../src/run-state/run-state-view.ts)) has no status of its own. It holds the newest
server record and the local intents not yet covered by it: a record replaces the held one only
when its version is newer. The server's answer to an intent names a version, and the intent
is retired when a record arrives at that version or later.
