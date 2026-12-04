# Transport state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [room protocol and acknowledgement](../loro-room-transport.ts)
- [connection state](../sync-status.ts)
- [browser signals](../connectivity-hints.ts)

## Room connection

A Live, fork or list room uses the same transport. See [session status](../../editor/.context/state-machines.md),
[list status](../../tree-list/.context/state-machines.md) and its
[server counterpart](../../../../../server/server/lib/.context/state-machines.md).

```mermaid
stateDiagram-v2
  [*] --> connecting: created (attempt 1)
  connecting --> connected: JoinResponseOk, after sending what the server's version lacks
  connecting --> disconnected: the socket closes
  connected --> disconnected: the socket closes, a rejoin, a suspect-offline hint, or 45 s without a frame
  disconnected --> connecting: the retry timer, or a retry-now hint
  connecting --> reset: JoinError document-deleted or a schema code
  connected --> reset: RoomError document-deleted
  connecting --> unauthorized: JoinError permission-denied
  connecting --> signed_out: close 4401
  connected --> signed_out: close 4401
  signed_out --> connected: JoinResponseOk, once the writer has signed in again
  signed_out --> unauthorized: JoinError permission-denied
  signed_out --> terminal: JoinError bad-auth or account-changed
  signed_out --> reset: JoinError document-deleted or a schema code
  state "signed-out" as signed_out
  connecting --> terminal: JoinError bad-auth or account-changed
  connected --> terminal: RoomError other than document-deleted or RejoinSuggested
  reset --> [*]
  unauthorized --> [*]
  terminal --> [*]
```

A sign-in lapse isn't terminal; keep the prompt and pending acknowledgement
wait across retries until Join answers. A terminal transport has to be replaced
by its owner, not woken by a retry hint. Back off on unknown room instead of
hammering the server before the create lands. Publish connected only **after**
sending the Join batch, so a queued press cannot pass its unsent typing.
See [receipt and saving](CONTEXT.md#received-and-saved).
