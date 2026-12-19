# Project shell contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [stable pane hosts](../DesktopProject.tsx)
- [stable placement and parked hosts](../layout/SlotGrid.tsx)
- [tab interaction](../shell/MainTabStrip.tsx)
- [sidebar selection](../shell/sidebar/SourcesBody.tsx)
- [chat Delete and Undo](../shell/sidebar/ChatDeleteProvider.tsx)
- [recents admission](../context/use-record-opened-document.ts)
- [project loader](../../../routes/_authenticated/spaces/$space.tsx)
- [typed document addresses](../../../lib/context-route.ts)

[Pane placement](pane-state-machine.md) and [sidebar version](tree-version-state-machine.md)
are separate from [address admission](editor-document-lifecycle.md). See also
[context tree](../context/.context/CONTEXT.md) and [phone shell](../mobile/.context/CONTEXT.md).

## The Space in the URL

`/spaces/<key>/…` takes the Space's UUID, its current slug, or an old slug that no other Space has
taken over; inside the app the Space
is always its UUID. The `$space` loader resolves the key (the router's
[key record](../routing/space-keys.ts), which keeps current slugs only, else `GET /api/projects/<key>`) and redirects to the
current slug before loading anything else; anything that needs "the Space in the URL" reads the
loader's `projectId`, never the param (`useRouteProjectId`). The codec prints the shown Space with
the URL's own key, so every href compared against the address bar agrees until the one canonical
replace (`useCanonicalSpaceKey`: create settled, rename from any device, stale list) moves it to
the current slug. The key record lives in router context, never a module: server rendering
serves many writers from one process.

## Desktop shell

Keep document hosts (mounted editors or viewers) direct children of the same
grid, keyed by document ID and sorted by key, never by slot. A React DOM move can reset caret and scroll,
and StrictMode can replay mount effects while child effects still use the
editor. Change grid area instead; a swap animates a transform on the new
layout, not the grid columns, which would reflow prose every frame.

The main pane’s browser address leads; tabs and the side pane’s saved item for
each kind follow it. Browser Back and Forward follow the URL history and may reopen
a closed tab. Editor toolbar Back and Forward (`Mod+[` / `Mod+]`) are separate: each
project keeps one shared 50-entry document history shared by Write mode’s main pane
and Chat mode’s side panel (see [pane placement](pane-state-machine.md)). Stepping Back
or Forward never closes open tabs, reopens a closed document into main when needed,
and survives swapping a document between the side panel and main; Back survives a
reload and Forward stays in memory only. A tab's `opener` is kept strictly for `×`
close-tab return order (and Cmd/Ctrl-click opens it in the background after earlier
siblings from the same opener). Closing the
current tab prefers its opener if still open, then its right neighbor, then its left,
then the lane's empty page. A deleted document's address can stay visible without a
tab record. While pointer-closing tabs, hold their width until the pointer leaves,
so the next close button stays under it.
Recents and tabs are options in the side picker, never fallbacks for an empty
side slot.

One hidden document may stay mounted for a warm return. Only an on-screen
(presented) host may write the review target or address, open a requested passage,
or close a view on removal. The session, not the kept mount, owns Undo.
Keep the hidden host out of layout work until it returns.

**Only an explicit sidebar request changes the sidebar's Work, version, or
section.** A sidebar pick, Show in folder, and Show more in the sidebar from a
draft dock qualify. Opening a chat or document, following a review link,
changing a page version, and Undo carrying an open chapter back into Draft do
not. Main can mark or reveal its row in the tree already showing. If a saved
source is temporarily unavailable, show Files without forgetting it.

## Routes

The accepted history entry owns identity continuity; path and name are display
facts. Repair a move or rename in the same navigation commit as its new
location in the tree. Loaders are not proof a navigation was accepted. Parse and repair
at the typed route boundary, never in a leaf.

Watch for the open review’s draft to close, not every press in the account.
Account-wide Apply or Discard updates would re-render the mounted sidebar
tree before feedback can paint.
Only on-screen hosts write review state. Main syncs the selected review target and change with its address:
an arriving entry leads, then the view can replace it. Side changes never write
the address. Focus and paint handoff belong to the presenting container.

## Navigation and chat

The sidebar Work is a default for creating a chat, never authority over a
created chat. The sidebar chat list can supply header or Work data but does not list
every subagent chat; don’t reject a subagent URL because it has no row. An archived Work's chats stay live; sending doesn't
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
doesn’t prove a document is missing or that the ID currently at a path
is the one the writer meant to open.

## Entry and offline

Same-project child navigation and history-state-only changes don't reload the
shell loaders. This permits warm offline editing, not cold offline boot.
Project creation's account-scoped record can stand in for pending loader data
but doesn't grant authority. Keep the basic editor in the loaded workspace
bundle so a writer can start offline; warming its code need not fetch project
owner and shell data.
