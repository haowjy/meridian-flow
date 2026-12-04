# Draft paragraph text

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Discard and reopen](../src/discarded.ts)
- [review units](../src/changes.ts)
- [removed paragraphs](../src/removals.ts)
- [Undo](../src/take-back.ts)
- [room boundary](../src/rooms/document-rooms.ts)

Live uses the block ID as its text key; a fork can select its own generation.

```mermaid
stateDiagram-v2
  state "Reads Live's text doc" as Live
  state "Reads the fork's current text doc" as Fork
  state "Paragraph not in Live removed" as Removed
  [*] --> Live
  Live --> Fork: First draft write forks Live
  Fork --> Live: Discard points to a fresh key
  Fork --> Removed: Discard records the removal
  Removed --> Fork: Undo restores the order
  Removed --> Fork: Unread draft typing restores the order
  Live --> Fork: Undo selects the prior doc
  Live --> Fork: Server merges a late write
  Fork --> Fork: Server merges a late write into current doc
```

Only the server may revive old draft text. An op in a retired text doc is
unread only if the Discard, the current doc and Live all lack it. Forwarded
Live typing can arrive on the fork socket before Live's own socket and is
not draft typing.

Forward Live updates into a generation before reading it again. Retired
generations don't receive Live updates. Don't compact Live and a fork
independently while a fork owns the paragraph's text doc: an offline update
may still depend on shared history.

A Discard keeps order and text identity for a hidden block. The removal
doesn't keep a caret on screen; the server answers it only for unread draft
text, never for a removal inherited from Live. Undo restores placement
without discarding later typing.

## Discarded changes

```mermaid
stateDiagram-v2
  state "Pending change" as Pending
  state "Discarded change" as Discarded
  Pending --> Discarded: Discard records the change
  Discarded --> Pending: Undo takes back the Discard
  Discarded --> Pending: Server sees a draft op absent from the record and Live
  Discarded --> [*]: Fork retired
```

Only structure keys still pointing to a Discard can reopen with it.
A later explicit edit or Discard replaces the pointer, so reopening an old
record cannot overwrite newer structure. Text-only Discard of one paragraph
uses the generation rule above.

Live ops remain read even if Apply preserved their draft peer IDs. Reopen
merges shown members into current text docs. It must not import a removed
member into a new key: the removal's read version would no longer screen its
text. Run the removal rule instead. Reopen is not an Undo step.
