# Port contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [edit orchestration](../src/integration.ts)
- [codec boundary](../src/codec-types.ts)
- [observation evidence](../src/document-observation.ts)
- [frontier reads](../src/frontier.ts)

## `AgentEditRooms`

Commit a batch and its Undo record in one transaction. Publish the caret only
after commit. Its position comes from the planned end of the replacement:
the last CRDT operation can stop before a shared suffix. The caret is not a
receipt field.

The core frees the copy returned by `readRoom`. Choose the draft fork before
the first read, even when nothing is stored for it yet. An existing document's
empty fork reads as Live; a draft-created document has an empty Live base.

## `FrontierLookups`

Replay per-document evidence across rooms. Freeze planning at the response
boundary; recording includes newer tool results for notices. The ordered IDs
remain usable for targeting even if the destination cannot check out the
frontiers. A stored result without block IDs cannot prove a full showing.

## `AgentEditCodec`

Keep labels and observation recording out of the codec. Code rooms use the
same single block as the editor and a verbatim codec rather than Markdown.

## `DocumentView`

Composition chooses one view for tool schema, read, write and grep. Positional
reads and copies can skip missing IDs, but an around read needs its center
and a positional read needs a survivor. Writes require every named paragraph
in order with no unselected paragraph interleaved.

Read and echo label the cut they record. Grep can seed but cannot replace
labels. Draft Changes uses the latest recorded labels without replacing them;
selectors still use the frozen labels for this response. Label deleted
blocks with the prior cut and credit full but not clipped neighbors as seen.

Keep a renderer under each stable name used by saved results. The legacy
hashline view can replay saved results; it cannot resolve a fresh call.

## `DocumentLinksPort`

An unprepared ref or address is a snapshot miss, never an invented location.

## `WriteContext`

Response identity is distinct from the writing session.

## Performance

Project once for a multi-block operation: per-block serialization can rescan
the document quadratically.
