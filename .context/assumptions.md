# Cross-system assumptions

Terms: [Flow glossary](glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Loro writes](../packages/document-model/src/write.ts)
- [diagnostic payloads](../apps/server/server/domains/observability/safe-event.ts)
- [receipt attribution](../apps/server/server/domains/collab/adapters/drizzle-reply-receipts.ts)

## Text merges through Loro

Tab typing, model writes, a press and an inverse are ordinary edits to the
same document lineage. They converge on copies that have seen the same edits.
This doesn't promise no overwrite: Apply intentionally lets a later decision
win, and the history must still record that decision. A tab ack is not
durability; after restart, Join must recover batches not yet saved. A model
write commits with its receipt. Import seeds a new identity, so it doesn't
need a prior edit.

Schema projection can omit a node it cannot represent without changing
what storage holds. Do not assume the model's read proves every stored
block was visible.

## Writer text stays out of logs and diagnostics

Sanitize at the event sink boundary and keep text out of emit fields,
including free-form error messages. The sanitizer only runs through the
configured sink. Keep request-body capture bounded and dev-only; a wire tap
records frame class, size and identity, not CRDT contents.
See the [diagnostics rules](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/architecture/diagnostics.md).

## Receipts say truthfully who did what

An inverse appends its own receipt; it never rewrites the original edit.
The immutable receipt and the Loro commit agree on the author. A Live import
of a draft preserves the source's attribution without claiming the original
turn wrote directly to Live. See [turn receipts](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/turn-receipts.md).
