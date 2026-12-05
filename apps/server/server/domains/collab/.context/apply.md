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

Applying text that links to a new file also applies that file's pending placement and
text, including new files it links to. Only the Space lists already admitted by the
press are eligible. Applying a target alone does not apply the edits that link to it.
Discard leaves linked files pending unless the selection includes them; a discarded
new file goes to Trash with its text even if another pending edit links to it; applying that
edit later leaves a link to the trashed file, shown as missing.

Apply takes what is pending when it runs, not a record list frozen by the client.
Use the press's transaction and the selected lists' write keys. Without an explicit list,
Work and draft scopes can span lists; document and change scopes use the owning Space.
Scratch and account files are not draft press targets. See [press access and timing](press.md).
