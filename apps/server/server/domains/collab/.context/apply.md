# Tree Apply

A press's tree half (`adapters/drizzle-press.ts`, [the press](press.md)) runs the tree Apply:
`createApplyTreeOperations` in `adapters/drizzle-apply-tree.ts` for Apply, `discardTreeRecords`
for Discard, and `undoApply` / `restoreDiscard` for their Undo. The text half is the press's own.

## The tree cut

A press's tree half is the package's `applyDraft` (`adapters/drizzle-apply-tree.ts`), run with
`treeListStore.submit` on the selected list in the press's own transaction. Its `only` is the
document's item: the pending records made on it, and a drafted delete of a folder above it that
took it along; the package adds what they stand on (`prerequisites`): the drafted creates of
the nodes they need, and, for each Work-created folder above where a record acts, that folder's
last drafted delete or restore before the record, so the folder lands as it stood when the record
was drafted (a card Undo of its restore then finds it in live). A folder's delete drafted after
the document left it, or after the record, stays pending. Earlier records on the same facts come
too. The press carries `saw`: the cut the draft list read its rows at (the selected list's id and
version vector, read before the rows; `treeCutOf`). A record admitted after it stays pending
(`after_press`); a cut naming another list (one rebuilt under a new id) is no cut, and an omitted cut uses the server's own. A record in the cut that the server's list does not hold yet stays
pending too: no cut refuses the press.

## Owners

Apply, Discard, and their Undo take one list's write key. With no list in the request, they take
the owning Space's list. Apply to an explicitly attached Space requires an editable
attachment and edit access in both Spaces. The viewer's own Personal Space is an
implicit editable attachment if it is not the owning Space. Undo of Apply also
needs edit access to the target because it writes that Space's Live copy. Discard
needs edit access to the draft and access to the selected list. Account files and
Scratch do not enter a draft press.

Turn restore, its Undo, and Work disposal span lists. They ask the transaction runner for the
lists' write keys together; if more are needed, it retries with the keys in sorted order.
