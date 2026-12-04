# domains/collab

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [domain wiring](composition.ts)
- [room writes](adapters/drizzle-agent-room.ts)
- [draft ownership](adapters/drizzle-work-drafts.ts)
- [edit history](adapters/drizzle-document-edits.ts)
- [room durability](rooms/postgres-document-rooms.ts)

Text authority is the Live Loro room or a draft fork. See the [collab contracts](.context/CONTEXT.md)
and [Markdown and schema rules](.context/document-authority-and-schema.md).

- Use the grant's explicit destination. A model edit plans and commits in one command on
  one connection, under the document owner's key. Never wait on a second connection from it.
- Each room copy has one owner that frees it. Use the schema-aware document engine and
  scoped codec for reads, seeds and writes; never substitute a projection for the room.
- Flush before the transaction or after it commits, not inside it. Certify Live derivations
  against both content and location stamps taken before reading the room.
- A press writes tree records through the list store under all selected Space keys; it
  never updates tree rows. Preserve [Discard and Trash semantics](.context/press.md#discard-and-what-goes-to-trash).

Changing draft review or Undo reply? Run `pnpm test:probes work-drafts press-on-the-stack turn-restore-on-the-stack` with local Postgres and an owned mock stack.
