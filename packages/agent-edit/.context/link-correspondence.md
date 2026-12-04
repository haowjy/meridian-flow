# Link identity on the write path

## Start here

- [link identity](../src/links/assign-refs.ts)
- [matching occurrences](../src/links/correspondence.ts)
- [shown facts](../src/document-observation.ts)

Stored links, images, and figures carry `doc:<id>` or `ahead:<uuid>` refs;
Markdown does not. Every Markdown-to-node door assigns refs in a prepared
holder scope, then applies assigned nodes without a Markdown round trip.

## Assignment

Preserve an old identity in the replaced span before using an identity shown
to the model. Links and images keep distinct address grammars.

An unchanged occurrence keeps its old attributes verbatim. A changed title or
suffix keeps identity while updating written metadata. A copied node keeps its
stored ref structurally; copies are never reassigned. Ahead refs are registered
before mutation, and a registration failure fails the write before anything is
applied, since the minted refs were never made visible. The command prepares the
minted refs again before echo serialization.

## Serialization doors

A find splice preserves occurrences outside the written span. If reparsing
changes surrounding syntax so spans cannot be trusted, assign the whole group
and emit a fallback diagnostic; identity remains safe even when formatting
churns.

## Shown facts and correspondence

Shown facts record `{ ref, address }` for identity-bearing occurrences actually
rendered by the scoped codec, together with holder URI and view. The result
ledger is keyed by rendered hash and item span, not by a later document read.
Unrendered items or mismatched reparses contribute no fact. Empty image
addresses are explicit evidence and may continue a picture written back over
the same empty source.

The pure correspondence helper resolves relative hrefs against the recorded
holder and current holder, considers liveness and latest showing, and chooses
one-to-one matches by opaque identity, address, label continuity, and stable
position tie-breaks. It never resolves targets or depends on markup internals.
Ambiguous correspondence must not credit writer content to the agent.

The host's `DocumentLinksPort` prepares rows by ID, settlement, and address in
batches. A scope miss is a diagnostic/typed snapshot miss, not a guessed path.
See [write architecture](write-architecture.md) and the
[link-identity design][design].

[design]: https://github.com/haowjy/meridian-flow-docs/blob/main/archive/work/model-tool-surface/design/link-identity-729-730.md

The import binder can supply validated planned identities; model commands
cannot.
