# Tree Apply

A press's tree half (`adapters/drizzle-press.ts`, [the press](press.md)) runs the tree Apply:
`createApplyTreeOperations` in `adapters/drizzle-apply-tree.ts` for Apply, `discardTreeRecords`
for Discard, and `undoApply` / `restoreDiscard` for their Undo. The text half is the press's own.

## The selected records

A press's tree half is the package's `applyDraft` (`adapters/drizzle-apply-tree.ts`), run with
`treeListStore.submit` on the selected list in the press's own transaction. Its `only` is the
document's item: the pending records made on it, and a drafted delete of a folder above it that
took it along; the package adds what they stand on (`prerequisites`): the drafted creates of
the nodes they need, and, for each Work-created folder above where a record acts, that folder's
last drafted delete or restore before the record, so the folder lands as it stood when the record
was drafted (a card Undo of its restore then finds it in live). A folder's delete drafted after
the document left it, or after the record, stays pending. Earlier records on the same facts come
too. On each selected list Apply takes records pending when it runs; the review request carries
no cut. See [the press](press.md#when-the-draft-or-its-spaces-change) for changes that arrive
around a press.

## Owners

Apply, Discard, and their Undo use the write keys of the Space lists in the press plan.
Without a list in the request, draft and Work scopes can span all their lists, and document
and change scopes use the owning Space. Apply and its Undo need an editable mount for an
attached Space. The viewer's own Personal Space is an implicit editable attachment if it is
not the owning Space. Discard needs edit access to the draft and read access to the selected list.
Account files and
Scratch do not enter a draft press.

Turn restore and its Undo use the same plan. Work disposal is separate and can retry with
more write keys.
