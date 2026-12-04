# features/draft-review — review of a Work's draft

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [review lifetime](DraftReviewProvider.tsx)
- [review toolbar](ReviewBar.tsx)
- [review widgets](../../core/editor/extensions/review-changes/ReviewChangesExtension.ts)
- [change navigation](ReviewStepper.tsx)
- [press and Undo](usePressCommands.ts)
- [account command journal](../../client/draft-commands/draft-command-owner.ts)
- [Changes list and notice](../project/shell/sidebar/ChangesSource.tsx)
- [page notice](PageNotice.tsx)

Review paints a fork; it does not put comparison text in the editable doc.
Review navigation belongs to the host address or side slot. Use the single
press command path for Apply and Discard of a change, document, draft or Work.

Hold pending rows through a successful post-settlement list read. A result
notice and editor history use one press Undo; the sidebar tree doesn't own
it. A partial result reports skipped Spaces and keeps Undo. A discarded
create goes to Trash whole; restoring it there puts it in Live.

[Runtime contracts](.context/draft-review.md) · [States](.context/state-machines.md)
