# Server composition and transport

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [composition root](../compose.ts)
- [thread socket](../ws-thread-handler.ts)
- [room socket](../loro-ws-handler.ts)
- [request authority](../auth-gate.ts)
- [model caret](../agent-presence.ts)

`lib` wires domain ports into Nitro. Domains cannot import back into it. Authorization
policy stays in the domains; routes and WebSockets adapt it.

## Composition

Use one session registry for writer and child runs. Child invocation closes over the same
runtime, not a second event driver. The thread hub is in memory; the journal is durable.

Close sockets and drain tree admissions before collab saves and frees document rooms.
Keep PostgreSQL available until app, listener and scheduler drains finish. The Nitro
patch lets dev worker shutdown call the runtime close hook without first waiting on open
WebSockets, which that hook itself closes. Remove the patch only when Nitro supports
that order and lets the hook reach Meridian's drain deadline.

## Tools and writer routes

Persist typed tool answers; render separately for the model and for the writer.
Write model-facing error copy beside the check. Shared file and context errors keep
domain facts; distinguish a failed current Work from a failed target, and don't guess
where the model should go next.

Binary reads decide media placement at the call. Static text extraction uses position
IDs and the source Markdown, so selectors behave like document reads without observing
an editable frontier or changing how tables and links are spelled.

Writer Work rebind appends the Notice in the binding transaction; the hidden context
update follows the next writer message. Rebinding back is an ordinary new rebind.

The viewer's identity read never resolves a path or consults a draft. An ID must still
be held in the project (or the viewer's User area) and have a read grant. Copy resolves
and rechecks an identity destination; same-list moves are tree batches, not HTTP calls.
Keep deterministic Copy refusals in the per-route durable-intent envelope; bare 401, 408 and 429 remain retryable. A malformed ID
must be rejected by its parser before the DB can turn it into an untyped 500. A global
envelope rewrite would change other routes' error handling.

## HTTP and WebSocket seams

Accept then close rejected WebSocket upgrades: Nitro's development proxy cannot
safely return a non-101 upgrade response. Register close pairs used by classifiers
in `WS_CLOSE`; transport-local closes stay local. Keep route tests out of the
production Nitro route tree.

See the [WebSocket machines](state-machines.md) for catch-up and room admission. Echo a
parseable thread request ID even on failure; stringify journal sequence values at the
boundary. An omitted cursor starts after the journal head, while explicit zero asks
for history.

The Join and thread socket name the intended account to guard against a cookie changed
by another tab. An account mismatch is terminal and checked before resource access.
The Join also supplies the [client schema](../../domains/collab/.context/document-authority-and-schema.md#schema-admission).
Client and server presence TTLs must agree: both peers expire entries from each
other ([`loro-presence.ts`](../loro-presence.ts) and the app's [`local-presence.ts`](../../../../app/src/core/editor/local-presence.ts)).
