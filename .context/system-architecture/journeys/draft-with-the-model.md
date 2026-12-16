# Draft with the model

A draft holds text and placement changes across eligible Spaces. Account
folders stay Live.

## Pick the Work

Does: Picks a Work, or None.

Sees: The sidebar follows its own Work pick. Rebinding the open chat moves its row without switching the sidebar. A new chat starts with the sidebar pick.

- Map: [project](../app.md#project), [projects](../server-workspace.md#projects)
- Machines: [Work archive and delete](../../../apps/server/server/domains/projects/.context/state-machines.md), [Composer Work binding](../../../apps/app/src/features/chat/.context/state-machines.md#composer-work-binding)

## Open a chapter in Write mode

Does: Opens a chapter in Write mode.

Sees: The chapter opens in main and a chat can sit beside it; the two panes never show the same kind.

- Map: [project](../app.md#project), [editor](../app-documents.md#editor), [core-editor](../app-core.md#core-editor), [Opening a document](../flows/opening-a-document.md)
- Machines: [Document session status](../../../apps/app/src/core/editor/.context/state-machines.md)

## Ask for an edit

Does: Sends a message with Draft selected.

Sees: The chat shows the send immediately and keeps it pending while its outcome is unknown.

- Map: [browser](../system.md#browser), [chat](../app-conversation.md#chat), [client](../app.md#client), [runtime](../server-conversation.md#runtime), [A message becomes an edit](../flows/message-becomes-edit.md)
- Machines: [Chat submissions](../../../apps/app/src/client/chat-submissions/.context/state-machines.md), [User-turn admission](../../../apps/server/server/domains/runtime/.context/state-machines.md)

## Watch the reply

Does: Watches the streamed reply.

Sees: Document writes leave a receipt. Stop can return the writer’s words to the composer. A closed Work or lineage can retain an in-flight change; restoring the owner reveals it.

- Map: [model writes](../draft-review.md#model), [reply card](../draft-review-reply.md#reply-card), [thread-client](../code.md#thread-client)
- Machines: [Turn status](../../../apps/server/server/domains/runtime/.context/state-machines.md), [Thread socket](../../../packages/thread-client/.context/state-machines.md)

## Find the changes

Does: Opens Space files.

Sees: Changes follows the picked Work. Under None the chat dock still reviews its own draft. Expanding more changes in the sidebar selects Work, Draft and Space files together.

- Map: [draft](../draft-review.md#draft), [sidebar Changes](../draft-review-app.md#changes), [mounted Space Changes](../draft-review-app.md#attached)
- Machines: [Draft review](../../../apps/app/src/features/draft-review/.context/state-machines.md)

## See the Work's tree

Does: Switches the sidebar to Draft.

Sees: Tree clicks and writes use that version. A page’s draft picker, Changes links and dock opens can pin a draft without switching the sidebar. After Undo Apply an open withdrawn chapter follows its draft. Sidebar Undo acts on the focused tree; editor Undo acts on text. A sidebar delete offers Undo in place; older deletes can be restored from Trash.

- Map: [Space tree lists](../draft-review-press.md#tree-lists), [tree history](../app-core.md#core-project-tree), [project](../app.md#project), [core-tree-list](../app-core.md#core-tree-list)
- Machines: [Draft review](../../../apps/app/src/features/draft-review/.context/state-machines.md), [Sidebar version](../../../apps/app/src/features/project/.context/tree-version-state-machine.md)

## Review a draft in the document

Does: Opens a Changes row or presses Review changes in the draft.

Sees: Each decision advances focus; Undo takes it back. The URL keeps the reviewed item and change for reload and sharing.

- Map: [editor](../app-documents.md#editor), [document review](../draft-review-app.md#page-review), [file-policy](../server-documents.md#file-policy)
- Machines: [Review changes](../../../apps/app/src/features/draft-review/.context/state-machines.md#review-changes), [Document session status](../../../apps/app/src/core/editor/.context/state-machines.md)

## Apply or discard

Does: Applies or discards the selected changes.

Sees: The chat bar acts across eligible lists, scoped sidebar controls on one. Discard puts only draft-created items in Trash and preserves their text. Undo can put them back pending, but Trash Restore puts them in Live. Skipped Spaces are named, not silently treated as changed.

- Map: [composer bar](../draft-review-app.md#composer), [press command](../draft-review-press.md#press-command), [PressEntry](../draft-review-app.md#press-entry), [One press and its Undo](../flows/press-and-undo.md)
- Machines: [A press's Undo](../../../apps/app/src/features/draft-review/.context/state-machines.md)

## Undo a reply

Does: Presses Undo on the reply receipt.

Sees: The card can offer Redo after reload. An applied edit can remain in Live with its inverse pending in the draft. A draft-only create goes to Trash with its text.

- Map: [reply card](../draft-review-reply.md#reply-card), [reply press](../draft-review-reply.md#reply-press), [PressEntry](../draft-review-app.md#press-entry)
- Machines: [A reply's Undo and Redo](../../../apps/app/src/features/draft-review/.context/state-machines.md#a-replys-undo-and-redo)
