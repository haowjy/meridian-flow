# @meridian/prosemirror-schema — structural contract

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [schema fence](../src/collab-schema-version.ts)
- [block identity](../src/block-id.ts)
- [nesting attributes](../src/nesting.ts)
- [empty document](../src/empty-document.ts)

## Why parity matters

The server never renders TipTap DOM, but it parses, diffs, mirrors and serializes the same
Loro documents. A server schema narrower than the editor's lets the shared binding
(`@meridian/loro-prosemirror`) decode on one side and fail on the other, so this package follows
the editor's structural surface.

## Contracts

Version strings cross boundaries; packed versions stay in SQL adapters. Local
replicas partition by major and minor, not patch. Join carries the client's
version.

## Surface decisions

- Lists and quotes are attributes, not nodes. Nesting must read arbitrary
  merged values without throwing or repairing storage.
- Blocks, table rows and cells have permanent IDs. Move preserves an ID;
  copy mints a fresh one. Markdown has no IDs; writing into storage assigns
  them before the room can key its text docs.
- Inline code excludes only itself so applying code retains comments, links
  and other formatting. Overlapping comments use individual Loro style keys.
  Draft state belongs to the room, never a mark or node attribute.
- Default alignment is null, not a second spelling of left. Images carry
  no marks. Upload tokens are document-only; refs are stored identity, not
  DOM or wire attributes.
