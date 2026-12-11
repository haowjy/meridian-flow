# agent-edit diff: block diff and correspondence

## Start here

- [word tokens](../src/diff/tokens.ts)
- [diff hunks](../src/diff/hunks.ts)
- [block correspondence](../src/diff/correspond.ts)
- [merge boundary](../src/content-merge/merge.ts)

`wordDiff` is the only word diff: the turn card's excerpt, Review changes and what the AI writes
must mark the same words for one change, so a second one would let them disagree. It rides on
`diffKeys`, so past `MAX_DIFF_KEYS` segments between the first and last change (about 1,000 words a
side) a paragraph's change is one removal and one addition, everywhere at once.


## Hunks and changes

Whitespace and marks count as edits in the receipt.

Words are split by a regex of our own (`segmentText` in [`tokens.ts`](../src/diff/tokens.ts)), never `Intl.Segmenter`, whose
word breaks follow the engine's ICU (Node keeps `a.b` one word and Chrome splits it). A token's key
must not depend on the order a schema lists a node's attrs (`stableJson`).

## Only diff the units whose nodes changed

Never reuse schema-bound tokens or nodes across schemas, and keep cached offsets unit-local (copied on publication) so moving a paragraph or typing before it cannot mutate another unit's coordinates.

Run refine, then separate, then canonicalize, because retaining a leading block token can turn a complete replacement into a partial edge.

An oversized paragraph over budget must still show one typo as one small hunk.

## Block correspondence: by id

Every block has a permanent `id` (`@meridian/prosemirror-schema` [`block-id.ts`](../../prosemirror-schema/src/block-id.ts): set where the block
is made, kept through split, join, paste and undo), so the merge does not guess which
block is which.

An ID pair is final and leftovers are never scored against each other; when blocks swap, the edited one stays so its edit travels, and a move against a removal is a clash.
