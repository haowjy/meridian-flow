# Tree list copies

Read through the account's TreeListRegistry and write through
core/project-tree/tree-actions.ts. A replacement can change the snapshot's
Loro document; don't hold it across renders. Resolve an address only once
listIsReadable answers; waiting isn't missing. Use session.replay(view)
rather than a reader-local projection.

A Scratch surface opens the owning list. The project catalog can read an
already open Scratch list, but doesn't open all of them. Uploads aren't on a
list. Work drafts replay only on Space lists, including attached and Personal
Spaces. The dev browser seam is window.__meridianTreeList.

[List state machine](.context/state-machines.md)
