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

Key the result ledger by rendered hash and item span, not a later document read.
Unrendered items or mismatched reparses contribute no fact. Empty image
addresses are explicit evidence and may continue a picture written back over
the same empty source.

Correspondence never resolves targets or depends on markup internals, and an
ambiguous match must not credit writer content to the agent.

The host's `DocumentLinksPort` prepares rows by ID, settlement, and address in
batches. A scope miss is a diagnostic/typed snapshot miss, not a guessed path.
See [write architecture](write-architecture.md).

Only the import binder (`ImportLinkBinder` in `domains/collab`) may supply
validated planned identities, so selected import files bind to each other
before reveal without another document capturing the path; model commands
cannot.
