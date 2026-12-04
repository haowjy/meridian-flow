# drafts contracts — the review wire

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [review rows](../review.ts)
- [commands](../press.ts)
- [draft owners](../owner.ts)
- [Work draft list](../work-drafts.ts)

Four names; never let one stand in for another.

| Name | Is | On the wire as |
|---|---|---|
| **draft** | A `drafts` row: the pending changes one Work, or one chat lineage under No Work, holds. | `draftId`, or `draft` |
| **item** | One document's reviewable change in a draft: its fork's text changes, its tree records, or both. | `itemKey` (`${draftId}:${documentId}`) |
| **command** | One writer action (a press or its Undo, a chat card's Undo, or a Copy), one `commands` row. | a client-made `commandId` |
| **presented address** | What the writer is looking at: the draft item, whether Review changes is on and against what, and the change in focus. | `item=`, `review=` and `change=` in the URL |

`change=` can name a change by any member block ID.

## Lists

- A list reports current reviewable work, not completed receipts. A tree-only
  item may be pending for review without a differing text fork.
- A not-yet-stored draft lists as empty so the browser can use a minted ID
  immediately. The draft must be stored before pressing it.
- A draft can span accessible Space lists; a reader may scope to one list.

## Commands

The request names a scope, not the versions shown during review. With no
list ID, a draft or Work press considers all its Space lists; a document
or change press still uses its owning Space. Undo only considers lists the
press changed. Changed IDs exclude skipped lists. The authenticated scope
and entire request body are part of its digest.
See [server press](../../../../../apps/server/server/domains/collab/.context/press.md).
