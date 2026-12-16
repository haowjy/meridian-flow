# Handoff seed

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [seed renderer](../handoff/seed.ts)
- [handoff seed port](../../threads/ports/handoff-seed-renderer.ts)
- [derivation](../../threads/domain/derive-conversation.ts)

Handoff settles its seed turn synchronously in the creation transaction with no
LLM call, no run claim, and no pending placeholder.

## Projection and lineage

Record the source and cutoff without copying source history. The seed turn is
created complete with frozen model text and source upload provenance, starting a
new lineage with no Work Scratch. The Handoff names the draft of the chat the
writer acted on, not the cutoff turn’s owner, unless the request names another, so the agent reads the pending text the
writer handed off. Advertise history tools in the seed only when
the destination holds access to them at the boundary.

The seed uses the same default page projection as history reads for the last
exchange (the last triggering input and the merged AI reply's last message), but
without page token cuts: the final reply is usually the plan or next steps the
new chat needs, and cutting it forces a history lookup before it can start.
