# core/editor/images — image ingress and document lifecycle

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [ingress boundary](ImageIngressExtension.ts)
- [upload lifecycle](image-workflow.ts)
- [pending anchors](pending-images.ts)
- [stored image rendering](ImageNodeView.tsx)

Insert the final document slot before sending bytes, and announce its token
before inserting so the first render can see the upload. A move keeps the
token; an undone or deleted slot doesn't.

- Resolve a held insert or replace target when the picker returns. Don't fall
  back to the current selection.
- For a finished insert, write source and clear token out of history so one
  Undo removes the insertion. For replace, clear the token out of history
  and commit source and alt as one historical edit.
- Persist width, not height or the pane's display cap. Preview resize in
  the DOM and hold the node through its one attribute write: setNodeMarkup
  replaces a leaf and can drop selection.
- Use one picture cap in prose and cells. Use object selection decorations,
  not node-view selection callbacks.
- Report ownership through session presence, never raw Awareness or progress
  on the wire. Do not infer abandonment from missing presence alone.

[Image contracts](.context/CONTEXT.md) ·
[Host adapters](../../../features/editor/surfaces/images/AGENTS.md)
