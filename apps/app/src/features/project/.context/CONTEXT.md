# Project shell contracts

[Pane placement](pane-state-machine.md) and [sidebar version](tree-version-state-machine.md)
are separate from [address admission](editor-document-lifecycle.md). See also
[context tree](../context/.context/CONTEXT.md) and [phone shell](../mobile/.context/CONTEXT.md).

## Desktop shell

Keep document hosts direct children of the same grid, keyed by document id
and sorted by key, never by slot. A React DOM move can reset caret and scroll,
and StrictMode can replay mount effects while child effects still use the
editor. Change grid area instead; a swap animates a transform on the new
layout, not the grid columns, which would reflow prose every frame.

Main's address leads; tabs and per-kind side slots follow it. Back and Forward
may reopen a closed tab. Closing the current tab prefers its right neighbor,
then its left, then the lane's empty page. A deleted document's address can
stay visible without a tab record. While pointer-closing tabs, hold their width
until the pointer leaves, so the next close button stays under it.
Recents and tabs are options in the side picker, never fallbacks for an empty
side slot.

One hidden document may stay mounted for a warm return. It is not presented:
it doesn't write review pins or addresses, admit passages, or participate in
view removal as an on-screen host. The session, not the kept mount, owns Undo.
Keep parked hosts out of layout work until they return.

**Only an explicit sidebar request changes the sidebar's Work, version, or
section.** A sidebar pick, Show in folder, and Show more in the sidebar from a
draft dock qualify. Opening a chat or document, following a review link,
changing a page version, and Undo carrying an open chapter back into Draft do
not. Main can mark or reveal its row in the tree already showing. If a saved
source is temporarily unavailable, show Space files without forgetting it.

## Routes

The accepted history entry owns identity continuity; path and name are display
facts. Repair a move or rename in the same navigation commit as its new
locator. Loaders are not proof a navigation was accepted. Parse and repair
at the typed route boundary, never in a leaf.

Observe only the addressed draft's close lifecycle. Account-wide Apply or
Discard progress would re-render the persistent tree before feedback can paint.
Only on-screen hosts write review state. Main syncs a pin with the address:
an arriving entry leads, then the view can replace it. Side changes never write
the address. Focus and paint handoff belong to the presenting container.

## Navigation and chat

The sidebar Work is a default for creating a chat, never authority over a
created chat. The primary chat list can supply its header or Work but cannot
reject a subagent address. An archived Work's chats stay live; sending doesn't
unarchive it. Main and the side have independent new-chat drafts, so a writer's
words don't surface in the other pane.

A delete notice belongs to the project, not a tree mount. Move unsent words to
New chat on delete; on Undo, don't take words back if the writer edited them
there. Undo can navigate back only if main and the chat slot haven't moved on.
The delete and restore share a command lane; for a never-created chat, recreate
its original submissions only after delete lands. Pending restore must suppress
snapshot and stream reads, and settlement resets the cached deleted error
rather than invalidating it for a refetch.

## Document admission

Record recents from main's presented host, not the open intent, which can get
ahead of persistence. The device record lands first; the server write waits
for list sync. Side and kept hosts never record an open. An unsynced list
doesn't prove absence or authorize the current occupant of a path.

## Entry and offline

Same-project child navigation and history-state-only changes don't reload the
shell loaders. This permits warm offline editing, not cold offline boot.
Project creation's account-scoped record can stand in for pending loader data
but doesn't grant authority. Keep the basic editor in the loaded workspace
bundle so a writer can start offline; warming its code need not fetch project
owner and shell data.
