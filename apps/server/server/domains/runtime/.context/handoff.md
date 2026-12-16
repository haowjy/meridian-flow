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
created `complete` with a `handoff-seed` custom block carrying frozen
`modelText` (`<prior-session-context>` plus source upload provenance). Handoff
starts a new lineage and No Work Scratch while retaining source provenance;
advertise `thread_history` in `modelText` only when `inheritedBake` holds it or
the destination agent's primary tool policy includes it.

The seed uses the same default page projection as `thread_history` for the last exchange
(the last triggering input — writer message or run-starting system notification — and the
merged AI entry's last message block, with its hidden-items line or `Tools: …` line when
there is no message at all), but without page token cuts: the last message is usually the
plan or next steps the new chat needs, and a cut costs it a `thread_history` call before
it can start.
