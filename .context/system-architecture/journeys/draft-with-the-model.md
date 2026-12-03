# Draft with the model

A writer asks the model for a chapter, watches it work, then reviews what it drafted and applies it
or throws it away. In Draft mode the model's writes land in the chat's draft: its tree changes (new
documents, renames, moves, deletes) and, per document, a fork room of the text, which the writer
opens and edits as the draft, and a press applies to Live or discards. The draft can stage writes
in its Space, editable attached Spaces, and the writer's Personal Space (Your files). Each Space
list can be reviewed on its own, or the chat bar can press all eligible lists together. The account folders `~/.mars/` and `~/.meridian/` always
stay Live.

## Pick the Work

Does: chooses a Work, the task this session belongs to, from the picker under the project name. "None" is the row for no Work.

Sees: the sidebar names the picked Work and shows its chats and drafts. With
None picked it shows chats with no Work first. Opening a chat under Other chats
leaves it there. Changing the Work in its composer regroups the row at once,
without leaving the chat or changing the sidebar pick. The Work menu counts
pending changes across each Work's Space and its current attachments. The
new-chat composer defaults to the sidebar pick and has its own Work control.
If that Work becomes unavailable the composer says "Selected Work unavailable."

- Map: [project](../app.md#project), [projects](../server-workspace.md#projects)
- Machines: [Work archive and delete](../../../apps/server/server/domains/projects/.context/state-machines.md), [Composer Work binding](../../../apps/app/src/features/chat/.context/state-machines.md#composer-work-binding)

## Open a chapter in Write mode

Does: opens a chapter from the project and switches to Write mode.

Sees: the chapter in a tab in the main area, and beside it the side pane with the last chat the writer had on screen, or a new chat about the chapter. Main and the side never hold the same kind: the Write | Chat switch swaps them.

- Map: [project](../app.md#project), [editor](../app-documents.md#editor), [core-editor](../app-core.md#core-editor), [Opening a document](../flows/opening-a-document.md)
- Machines: [Document session status](../../../apps/app/src/core/editor/.context/state-machines.md)

## Ask for an edit

Does: types the request in the message box and sends it. A chip beside the box reads "Draft" or "Auto-apply" (what the model's writes do); the Agent picker sits beside it.

Sees: the chat opens at once with the message. The send stays pending and retries if the server doesn't answer. A rejection shows on the chat.

- Map: [browser](../system.md#browser), [chat](../app-conversation.md#chat), [client](../app.md#client), [runtime](../server-conversation.md#runtime), [A message becomes an edit](../flows/message-becomes-edit.md)
- Machines: [Chat submissions](../../../apps/app/src/client/chat-submissions/.context/state-machines.md), [User-turn admission](../../../apps/server/server/domains/runtime/.context/state-machines.md)

## Watch the reply

Does: reads the reply as it streams.

Sees: tool and helper (subagent) cards appear where the turn started them. A reply that wrote files keeps a collapsed "Changed N documents" receipt, whether its writes landed in a draft or in Live. Stop in the message box ends the reply; the message above a stopped reply then has Edit, which puts its words and chips back in the box, above anything typed there, to fix and send again.

If the Work closes while a write is in flight, the chat says where it went
without opening the tool details. Restoring the Work reveals the draft. A
frozen chat lineage works the same way: restore a chat to see the change. A new chat's Files pane can reach its Scratch room before the chat exists on the server; it stays loading and reconnects when creation catches up.

- Map: [model writes](../draft-review.md#model), [reply card](../draft-review-reply.md#reply-card), [thread-client](../code.md#thread-client)
- Machines: [Turn status](../../../apps/server/server/domains/runtime/.context/state-machines.md), [Thread socket](../../../packages/thread-client/.context/state-machines.md)

## Find the changes

Does: opens Space files in the sidebar, where a collapsible Changes section appears above the folder tree while there are drafts to review (the Space files tab icon shows the pending count badge).

Sees: the Work's drafted documents with "Apply all" and "Discard all" on the Changes header, and the same two on each row. A folder the Work changes heads the documents under it ("New", "Was Arc 2", "Moving into Book One"); a new document's row says where it lands ("New in Manuscript/Arc 3"); a change that cannot land says why in a red line, and still does after Apply. Under None no Work is in scope; the chat’s dock still shows its own draft. When the picked Work has nothing to review and another Work does, a quiet row above the tree names that Work and its count, and picking it switches the sidebar to it.

- Map: [draft](../draft-review.md#draft), [sidebar Changes](../draft-review-app.md#changes), [mounted Space Changes](../draft-review-app.md#attached)
- Machines: [Draft review](../../../apps/app/src/features/draft-review/.context/state-machines.md)

## See the Work's tree

Does: picks the Work's draft in the sidebar's version chip at the right of the top strip, which reads "Live" (offered while the Work has pending changes).

Sees: the project's sidebar tree turns to the Work's draft at once (the browser replays it from its copy of the list), and the open page switches to its draft if it has one. A click opens a document on its draft; a rename, move or new document goes into the Work's draft. The selected draft also shows its changes in Attached spaces. Detaching a Space hides the changes until the Space is attached again. The chip now reads "Draft"; picking Live in it brings back live, and the page with it. On Live, a jade dot marks each row the Work changes, and a page the Work drafts opens live with its chip neutral; the chip's menu lists the draft. Picking a version in the chip, or opening a change from the inline Changes section, moves the toggle with it. Links in a draft and its chat open files the draft adds, even after they move. Apply makes a draft target reachable in Live. Undo of Apply returns it to the draft, so the Live link waits again; Discard makes the draft link wait too. Ctrl+Z in the sidebar takes back the writer's latest tree change in the source on screen, made in the view on screen; a change someone has changed since is skipped with a notice.

- Map: [Space tree lists](../draft-review-press.md#tree-lists), [tree history](../draft-review-app.md#tree-seat), [project](../app.md#project), [core-tree-list](../app-core.md#core-tree-list)
- Machines: [Draft review](../../../apps/app/src/features/draft-review/.context/state-machines.md), [Sidebar version](../../../apps/app/src/features/project/.context/tree-version-state-machine.md)

## Review a draft in the document

Does: opens a drafted document, then presses "Review N changes" beside the Draft chip, or clicks its row in Changes.

Sees: the plain draft first, typing as on Live. Review changes puts Live's text of each changed paragraph above the draft's, in muted ink, with × and ✓ in the margin beside it (Side by side puts Live in a column of its own). A line above the toolbar says what the draft is compared against and holds the stepper ("3 of 12", counted over the whole draft, chapter to chapter), the chapter's × and ✓, and Close. Every changed block is a stop, a rule or an image too; a change that left the text alone says "Moved" or "Style" in place of the old text. A change's × or ✓ takes it at once and the next change takes the focus; Ctrl+Z takes it back. Back, Close or Esc leave Review changes; the address keeps it, so a reload or a shared link opens the same change.

- Map: [editor](../app-documents.md#editor), [document review](../draft-review-app.md#page-review), [file-policy](../server-documents.md#file-policy)
- Machines: [Review changes](../../../apps/app/src/features/draft-review/.context/state-machines.md#review-changes), [Document session status](../../../apps/app/src/core/editor/.context/state-machines.md)

## Apply or discard

Does: presses Apply (the filled green button) or Discard (quiet text).

Sees: after Apply, the Work's tree changes (a move, a rename, a new document) and its text changes are live. Apply or Discard takes one change, a document, a draft, or every draft of the Work. The chat's Apply and Discard act on eligible changes across Space files, Your files, and attached Spaces in one step. Scoped sidebar Changes controls act on the Space they sit under; an unscoped Work action can span Spaces. After Discard, they are gone and the project reads as it did; Discard does not ask first, and a notice reads "Draft of … discarded." with Undo. Only a document or folder the Work created goes to Trash, where Restore brings it back into the project. The notice's Undo, the sidebar's Undo step or Ctrl+Z in the document takes an Apply or a Discard back while the tab is open, and puts the writer back where they were before it: a created document or folder is pending in the review again, out of Live and out of Trash. Trash's Restore brings a discarded created document into Live instead; after it, that Undo has nothing left to do. If a chat-bar action skips a Space, its result line says why alongside the changes that went through. The pending rows and their actions are still usable. If nothing went through, a brief failure pill says so.

- Map: [composer bar](../draft-review-app.md#composer), [press command](../draft-review-press.md#press-command), [PressEntry](../draft-review-app.md#press-entry), [One press and its Undo](../flows/press-and-undo.md)
- Machines: [A press's Undo](../../../apps/app/src/features/draft-review/.context/state-machines.md)

## Undo

Does: presses Undo for a reply's Live edits on its receipt, the card that lists every document
the reply wrote. There is no Redo for Live edits: to get them back, ask the model to write them again.

Sees: live edits go back. If a Draft reply also edited the account folders, one Undo takes back
both its live account edits and its still-pending draft edits. The receipt stays.

- Map: [reply card](../draft-review-reply.md#reply-card), [Live reply Undo](../draft-review-reply.md#reverse-turn), [combined reply Undo](../draft-review-reply.md#combined)

## Undo in a draft

Does: on a Draft chat's reply, presses Undo on its receipt (one per draft the reply wrote in,
unless the receipt offers the combined Undo for a reply that also edited the account folders),
or opens one of its chapters there.

Sees: a chapter opens in Review changes at the reply's edit. Undo takes back what the reply did
in that draft across all its readable lists: its text and its pending renames, moves and deletes.
Live stays as it is. If the writer already applied an edit, its inverse becomes a pending draft change; a document the reply made and left pending goes to Trash. The button shows while the reply has something there to take back. The receipt then reads
"Undone in draft" with Redo, in every tab and after a reload. Redo takes back the Undo in the
draft without changing Live. Ctrl+Z in the chapter or Undo in the sidebar takes it back too, as
for any press. If a Space was skipped and some changes went through, the composer bar's result
says why and offers Undo.

- Map: [reply card](../draft-review-reply.md#reply-card), [restore press](../draft-review-reply.md#restore), [DraftCommandOwner](../draft-review-app.md#command-owner)
- Machines: [A press's Undo](../../../apps/app/src/features/draft-review/.context/state-machines.md)
