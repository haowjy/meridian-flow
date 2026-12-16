# drafts contracts — the review wire

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [review rows](../review.ts)
- [commands](../press.ts)
- [draft owners](../owner.ts)
- [Work draft list](../work-drafts.ts)

Draft, item, command and presented address are four different things; never pass one for another. `change=` can name a change by any member block ID.

## Lists

- A list reports current reviewable work, not completed receipts. A tree-only
  item may be pending for review without a differing text fork.
- A not-yet-stored draft lists as empty so the browser can use a minted ID
  immediately. Store the draft before pressing it: a press only acts on stored
  drafts, so pressing an unstored one changes nothing.
- A draft can span accessible Space lists; a reader may scope to one list.
- The Space draft list (`GET /api/projects/:id/drafts`) excludes No Work drafts,
  archived Works and trashed Works because chat placement only targets active
  named-Work drafts.

## Commands

The request names a scope, not the versions shown during review, because a press
acts on whatever is pending when it runs rather than refusing stale review
([Apply and Discard](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/apply-and-discard.md#apply-is-an-import)).
With no list ID, a draft or Work press considers all its Space lists; a document
or change press still uses its owning Space. Undo only considers lists the
press changed, and changed IDs exclude skipped lists so callers know what
actually moved. The authenticated scope and entire request body are part of the
command digest so replaying one command ID with a different body conflicts
instead of returning the cached result.
See [server press](../../../../../apps/server/server/domains/collab/.context/press.md).
