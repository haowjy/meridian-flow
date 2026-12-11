# Content merge

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [`contentMerge`](../src/content-merge/merge.ts)
- [merge rules](../src/content-merge/rules.ts)
- [placement merge](../src/content-merge/merge-order.ts)

[`rules.ts`](../src/content-merge/rules.ts) is the full rule list for the three-way block merge. Do not add a merge rule, repair or rescue without the owner's decision; its name in [`rules.ts`](../src/content-merge/rules.ts) makes the choice inspectable, and its count must carry no writer text.

## The rule

A change only one side made applies, and the same change on both sides applies
once. Where the merge cannot tell what either side meant, the draft wins as a
counted clash rather than combining blocks, doubling them or silently dropping
words ([Blocks and the Content Merge](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/blocks-and-merge.md#the-content-merge)).
The fixtures and word oracle check losses and duplicates.

Treat no blocks and one empty paragraph as the same empty document, because
the editor cannot show zero blocks.

### Block attributes: `block-attributes-merged`

Settle attributes of a kept block before the token merge, so one side's
indent and the other's checkbox or text can both land. Resolve conflicts per
attribute, favoring the draft. A hunk filter may change the payload, not the
original side range.

### Stretches: `draft-wins-stretch`

Settle removal against a changed block, incompatible restructuring, and
content inserted inside a join before the token merge. Restore Live's side of
that stretch to base for the token pass; copying the draft into Live here can
double it when the order also differs. Text against a compatible move, join
or split can travel with the block.

Choose the globally longest moved-text source before checking whether the
other side changed it or also pasted the text. Filtering candidates first
can lose moved words. Use the same match in modifying and report-only passes.

## Known losses

- Some cut-and-paste races duplicate text because characters have no identity
  across the two sides. A join across a moved block can also appear as
  deletion plus insertion.
- An ambiguous stretch or incompatible table can lose Live edits in the
  winning draft structure. These are counted clashes.
