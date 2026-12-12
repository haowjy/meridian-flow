# thread-client state machines

Used by the app and `./mf`. See [shared contracts](CONTEXT.md) for entry points and run-state rules.

## Thread socket

One shared WebSocket and its protocol handshake.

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

One thread's subscription on that socket.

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

## Branch switch command

Switching to another version is a `{ kind: "branch", requestId, targetTurnId }` variant of
`createHandBackOperation` in [`src/hand-back/operation.ts`](../src/hand-back/operation.ts),
sharing the same command-that-may-have-landed machine (`posting`, `confirmed`, `refused`,
`ambiguous`, `unsaved`, `unwritten`). On `confirmed`, it applies the returned active-branch
snapshot and writes any `handedBack` messages to the host's store under the same `requestId`,
replaying the exact `requestId` on retry, resume, or re-selecting the same target while
`ambiguous` or `unwritten`.
