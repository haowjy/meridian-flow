# Tree Apply

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [tree Apply and Undo](../adapters/drizzle-apply-tree.ts)
- [press transaction](../adapters/drizzle-press.ts)
- [record selection](../../../../../../packages/project-tree/src/apply.ts)

A document press selects its own pending records and earlier changes they depend on. A
drafted folder delete counts only if it took the document along. Keep the prerequisites
that make a Work-created ancestor stand as it did when the selected record was drafted;
the Live copy must still be reversible. A later folder delete stays pending.

A fork's comment anchor and its pending comment create are prerequisites of the same
press. Selecting a new comment also selects the chapter changes that anchor it, not other
chapter changes. The tree must give the comment a Live placement before Apply imports the
anchor. Discard removes the anchor from the fork and retains the comment's text in Trash.
The planner reads pending fork links and placements; it cannot use the Live-only comment index.

Apply takes what is pending when it runs, not a record list frozen by the client.
Use the press's transaction and the selected lists' write keys. Without an explicit list,
Work and draft scopes can span lists; document and change scopes use the owning Space.
Scratch and account files are not draft press targets. See [press access and timing](press.md).
