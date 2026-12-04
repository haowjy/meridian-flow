# features/project — desktop project shell

Route grammar and `?work` are in
[Project Addresses Are Screen-First](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/entry-and-navigation.md);
identity order and admission are in
[Routes find their document by identity](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/browser.md#routes-find-their-document-by-identity).

## Desktop shell

Desktop renders a single flat grid with stable direct-child slots:

```text
rail-l | left-resize | center | dock-resize | dock
```

`dock` is the side's slot id. Each host (`SlotGrid` `hosts`: `{key, slot, children}`) is keyed by
what it holds, a document (`document:<id>`) or the chat. Moving an item between main and the side
changes its `grid-area`, or parks it; it doesn't portal, reparent or remount a stateful surface.
`DesktopProject` lists the document hosts sorted by key, never by place: React moves a keyed child
that falls behind a sibling, and a moved host's DOM is re-inserted (scroll and caret reset) and,
in development, its effects are replayed (the app runs under TanStack Start's default
`StrictMode`), which destroys a live editor while its child effects still hold it (#1351). The
cost is that DOM (tab) order among documents follows their ids, not main-then-side.

Main holds tabs, one lane per kind. `client/project-shell/main-tabs.ts` is the one record of what is
open in main: `{document, chat}`, each lane an ordered list of tabs and the `selected` one (the pane
page's "current" item of that kind), per project in this browser tab's sessionStorage, so a reload
keeps them and two windows keep their own. The address still names main's item. Arriving at an
address (`useMainArrival`, the only caller of `arriveMainTab`) opens or selects its tab in that
kind's lane, a new one to the right of the lane's selected tab; the address no longer resolving ends
the arrival, so a document that comes back at it (restored from another window) arrives afresh, and a
document main shows always has its tab in the record. A send from the side's composer opens no main
tab: main's composer send navigates, and the arrival opens the tab. Later descriptor changes only
refresh a tab that is still open. Selecting a tab opens its item (`useMainTabCommands`, lane-generic;
a document on its view's draft or Live, `useOpenInMain`); closing main's tab replaces the entry with
its right neighbour, else its left, else the lane's empty page (Browse files; the new-chat
composer). Back and Forward reopen a tab the writer closed, by design: the address leads, the tabs
follow it. A close, a Discard, a removal or a vanished document closes its tab through the
coordinator's `tabs` port (`forget`; a draft-only page switched to Live closes it once main's address
has left, so main's page is not drawn without it); a deleted chat, one `useMissingChatFallback` finds
missing, or one deleted elsewhere (`useDropGoneChatTabs`, which also moves its unsent words to the New chat box (`cleanDeletedChat`) and main off it to a new chat: the project's chat list holds
primary chats only and learns of a delete elsewhere only by refetch; a delete's `project-chats-hint` names the removed chat ids and closes those tabs without a request; the owner-gate probe runs only at mount and on a hint marked `recheckTabs` (a deleted Work, a reconnect), one batch at a time, so a subagent's
chat is never judged by it), drops its chat tab (`dropMainTabChat`). The commands read the lane the
strip draws (`useLiveTabs`). `MainTabStrip` draws the mode's lane in main's band:
documents in Write, chats in Chat, with the inset sheet's folder-tab look and a per-kind chip (a
document's name; the chat bubble and the thread's live title). What main shows never depends on the
record: main's document with no tab in it, or an address that names nothing, is the active chip
after the tabs, so a link to a deleted chapter keeps its URL and shows the removed page in a tab of
its own. New (+) follows the lane's tabs only, never an unavailable address, where it would read as
a new one of those: New document in Write, New chat in Chat. Tabs follow Chrome: one
width for all (240px, shrinking together to the start of their name; the open tab keeps room
for its ×), the × in the same place on each, and while the writer closes tabs with the pointer the
widths hold until the pointer leaves the strip, so the next × lands under it (`holdTabWidth`; one
value per window, since each document has its own band). Past that the strip
scrolls, with no scrollbar and a faded edge where tabs are behind it (`useScrollEdges`,
`scroll-fade-x`, as the editor toolbar). The keyboard follows the tabs pattern: main's item is the
one Tab stop, arrows, Home and End move along the strip, Enter opens; each document's page has its
own band, so the focus follows to the new one. The band's far right holds the tab list
(`MainTabMenu`, while the lane has a tab): Close all, then every tab, the open one filled. Close all
sends main to the lane's empty page unless it is there already. Every control in the band shares the
chips' centre line. Stored tabs of documents deleted while the window was closed, and of chats the
project's list no longer holds, are not drawn once the list has loaded, and a tab
shows its item's current name and place (`useLiveTabs` in `client/project-shell/live-tabs.tsx`, one projection a `LiveTabsProvider` shares, read
by the strip, the tab list and the side's document list; the record is left alone, so a document
that comes back has its tab). A tab's Live or Draft view is its document's view, so it is per tab
already. The phone draws no strip; it records arrivals the same way.

Where an item opens and what each pane shows are the rules of [`pane-state-machine.md`](pane-state-machine.md).

Main shows what the address names, resolved by `resolveMainDocument` / `useMainDocument`
(`views.ts`), the resolver the phone uses too; `MainViewProvider` / `useMainItem` carry
`{item, document}`. The side shows one item, never main's kind. The project keeps one slot per kind
(`client/project-shell/store.ts`, per account and project in each browser tab, seeded from the
device, never in history): the last chat and the last document on screen in either pane, or none.
`useMainArrival` (`use-main-arrival.ts`) is the one writer for main: every arrival of main, a
document or a chat, writes its kind's slot (none on main's empty pages: the landing, the new-chat composer and
Recent chats), so the side never holds what main left empty. A pick or link into the side writes the
other kind's slot. `resolveSide` (`side/side-item.ts`) is then only a read: the side shows the slot
of the kind main is not, and a change of kind needs no swap code, because the slot of the kind
main left already holds main's last item. Beside a document or the landing: the chat slot, else a
new chat. Beside a chat, the new-chat composer or Recent chats: the document slot if it
opens, else nothing (the side's empty state). Nothing else is a source: not recents, not main's
open tabs, so a document the writer closed does not come back. While main's document is opening,
the side keeps what it showed. Nothing derives the side from activity (the chat that last edited
a document, the documents a chat touched): the writer's own state decides. The writer's New chat,
in either pane, nulls the chat slot (`openNewChat` arrives at the composer; the side picker's New
chat writes it). `fitsBeside` is "the item's kind differs from main's mode". The picker
(`side/SidePicker.tsx`) offers only the other kind. Beside a document: New chat,
then the scoped Work's chats (pinned first) and Other chats, grouped by `useChatGroups` as the
sidebar's Chats list is. Beside a chat:
`DocumentChoices`, one list also drawn inline in main's Write landing (`RecentDocumentsLanding`) and
in the side's empty pane: search, optional New document button, open tabs (in popovers), Recently
opened, then the file explorer (`SideExplorer`: the project's areas through `useProjectMenuSource`,
stepping into folders with `DrillInMenu`'s drill model and a breadcrumb back bar). In the side and
popovers (`editableOnly`), only documents that open in the editor are offered (each source's
`editable`) and the explorer shows others disabled; main passes `editableOnly={false}` so read-only
viewers remain reachable. Recents and the tabs are choices on offer, never a source of the side. A document fits beside only
once it is described (`describe` in `context/open-project-document.ts`) and opens in the editor:
one that doesn't (removed, an upload) leaves the side empty. While a describe is out, the side
keeps what it showed. The header names the item and says no reason for it. `side/SideView.tsx`
holds this state and the placement command; both shells read it, and the phone's
sheet shows the same item. The sheet is no history entry: Back while it is open dismisses it and
leaves main where it is. Back and Forward move main only; the side follows the slots.
Every link, door and reveal of an item, and every pick in the side's picker, follows one placement
command, `place(item)` (`side/SideView.tsx`, `placeIn(kind, main)` in `side/side-item.ts`): main's
kind opens in main, the other kind in the other pane, which is the same rule from main and from the
side. A chat's upload is neither kind: no pane holds one, so it opens in the upload viewer wherever
its door is: `useLinkPlacement` lets the opener place beside (`placeBeside`) only after its lookup. A surface in no pane (the left sidebar) opens in main without asking `place`
(`useOptionalPlaceHere`, `usePlaceChat`). Each host provides its pane (`PanePlaceContext`,
`pane-place.ts`: the document host, the chat surface, the phone's sheet and main chat); `place` no
longer reads it, but focus (a chat in main takes it), the draft scope and the announcement do. For the
side, `place` writes the slot (and the draft and Work a document shows) and has the side seen: the
desktop opens it, the phone opens the sheet; for main the caller opens the item, since only it knows
how.
Documents come through `useLinkPlacement` (`review-launch.tsx`: editor links, transcript links,
chat doors, the draft dock's rows and a reply's "Drafted N documents" rows). Chats come through
`usePlaceChat`, behind `ChatThreadNavigation` (spawn doors, the subagent button) and the
conversation reveal (`useRequestConversationReveal` carries the pane, so a reveal in none goes to main: a change's chat
in a document, a subagent link in a chat). So a subagent link inside the side's chat replaces the
side. The click's modifier (cmd, ctrl, middle) places nothing and the link follower treats every
follow alike (a newer follow aborts the last): main's opener has no new-tab mode.
A page only a draft holds (created by it, or deleted live) is described from the draft its
view pins (`useDescriptions` in `side/SideView.tsx`), the way main's address describes it. The side
checks that the pinned draft's tree still shows the document, not whether Live has it. The sidebar tree marks main's document only, never the side's. Each header renders inside its host
(`shell/MainHeader.tsx`, `side/SideHeader.tsx`); while the side is closed, the panel toggle is
the only way back to it.

The side's new-chat composer keeps its own draft (`side-new-chat`, one per project in each browser
tab), apart from the one `/chats` and main's new chat use: words typed in `/chats` never show
beside a document, and the side's new chat starts empty without auto-attaching main's document. A
Send that fails after the chat was made returns its words to main's new chat, where the dissolved
chat reopens.

Which documents are mounted is one list, `PresentedDocuments` (`client/project-shell/presented-documents.ts`):
each document host registers its current descriptor there, and `shown` orders them newest on
screen first. Besides main's and the side's document, the newest open tab shown that is off screen
stays mounted as the kept host, hidden for a warm return, so at most three documents
are mounted (main, side, kept). The kept host no longer holds undo: a session owns it, and the
session registry keeps a session no host holds while its history has something to undo or redo,
for any document, tab or not ([editor context](../../../core/editor/.context/CONTEXT.md), "Live
session teardown"). A kept return measured about 80 ms (16%) faster than a remount on a 4,000-word
document, which is all the kept host buys now. A parked host (`SlotGrid`) keeps the size of the slot it left and sets
`content-visibility: hidden`, so an edit into the kept document lays out nothing until it returns. The kept document is mounted but not presented:
it reviews nothing, admits nothing, writes neither pin nor address, and
is not on screen for removals or availability. A close, a Discard and a removal `forget` the
document through the removal coordinator, so nothing picks it again and its host unmounts (taking
its draft-only presentation with it). Nothing here is persisted.

Slot wrappers paint their material, and document shells stay transparent. Every page is paper:
`page-sheet` applies `paper` (`styles/globals.css`: the `paper` and `paper-ink` tokens re-pointed as
the page and its ink), documents and chats alike, the phone's page uses `paper` directly, and an
active tab chip takes the same surface.

The Write | Chat switch (`shell/MainModeSwitch.tsx`) is main's mode, read from main's item (a chat,
the new-chat composer or Recent chats is Chat, anything else Write) and never stored. Pressing it swaps the
panes: main navigates to what the side holds of the pressed kind, else that lane's selected tab, else
the lane's empty page (Browse files; a new chat); the side then shows what main left, by the slot
rule. The pressed side shows until main's item agrees.

Under it, the sidebar's sources (`shell/sidebar/SourcesBody.tsx`, also the phone drawer's) are one
strip: Chats, Space files, Attached spaces, Your files (the viewer's Personal Space at `~/spaces/me/`,
hidden when already inside the Personal Space), and Agents. Attached spaces has its own full-height pane. Hover its tab while dragging a
file to reveal the mounts, then drop on an editable mount to copy there. Hovering Space files
brings the home Space's tree back for a copy in the other direction. Scratch, Unfiled (with its
count) and Trash are quiet rows at the foot. Scratch is the picked named Work's
notes, one more tree source over that Work's tree; under No Work there is none, and a chat's
notes stay in its Files menu.

**The sidebar owns its picked Work, Live/Draft choice, and section.** Before changing any
of them, ask: did the writer ask to change the sidebar? A sidebar pick or chip does; so
does a command with a named sidebar destination, such as Show in folder or Show more
in the sidebar from the chat's draft dock, which selects that Work, Draft and Space files.
The three choices live beside each other in `client/project-shell/store.ts`, per account and
project in this tab, seeded from the device. The section starts at Chats with no saved choice and
survives reloads and the phone drawer closing. When Scratch or Your files is unavailable, Space
files shows without overwriting the saved choice. Clicking a sidebar row opens its item in main.
Opening a chat or document, following a draft review link, changing the page's version
or the composer's write mode, and following a chapter back into Draft on Undo never
rescope the sidebar. Main may mark its row and expand its ancestors in the section and
tree already showing; it doesn't switch sections or versions to find the row. See
[Sidebar version](tree-version-state-machine.md) for how sidebar picks drive page versions.

Widths are per slot; the sidebar and the side panel each have one open/closed
preference for every kind of main. Preferences hydrate before the desktop component
mounts, and `ProjectView` gates the mount rather than placing a conditional between hooks. One
merged layout subscription is the only whole-preferences subscription.

The two panel toggles are `ProjectShell`'s corner buttons, drawn once over the grid, so they
never move when a panel opens or closes. A header under one keeps a `PanelToggleSpacer` in its
place instead of a button of its own. A panel's content slides in on open; the grid columns
change in one step, because animating them reflows the chapter on every frame. A host moving
between slots (the panes swapping kinds) glides by transform from its old box, laid out at its new
size and clipped, so text never scales (`SlotGrid`'s `useGlide`). Region separation is tonal. Repeated header primitives are
shared.

## Routes

The authenticated project route keeps `ProjectView` mounted across same-project child paths.
Typed route controllers own push/replace, and leaves parse no URLs. `repairAddress` is reserved
for canonical, entry-guarded replacement.

Rename or move prepares the open document's new locator and the replacement address as one
navigation commit, so the old address keeps its identity continuity until the new one is accepted.

A presented document is its id; its path, name and owner are a display cache the list
refreshes. The history entry keeps the continuity (`meridianRouteDocument` in `location.state`, beside
`meridianProjectSelection`): the last document id its address resolved, kept for the place that
address spells, so Back, Forward and reload each find the document their entry showed. While the
address stays at that place the route is that document wherever the replay now puts it (a rename
or a move), and a path another document later takes is not it. A new entry has no remembered id
until it resolves one. A review address names its document by its item, so a review is that
document; leaving the review keeps what the address last resolved, because the drafted path still
has to be repaired to the live one. There is no selection state, revision or fence to order.

A plain address resolves against the replay of the list (`resolveReplayAddress`): to a document,
to "not there" once the list has synced, or to "waiting for the list" until it has. A bound
document this source's tree does not list holds (`held`), and `ReadableProjectRoute` decides what
to show from the id, every source's tree (`useProjectTrees`) and the id's standing
(`ProjectStandings`): found in another source, the route goes there, to that source's owner;
in Trash, main shows its
Trash view, unless a draft retains the document or the writer's own removal is sending main back;
purged, the Trash view says it is gone for good; in no list once synced, the id is forgotten and
the address decides. The observer never navigates main: it keeps copies, notices and recents.
The move takes a plain navigation ticket, never the writer's intent. A denied list shows the error
with Retry. A draft-only document is not found by its path on either shell: its review binds on
arrival. Desktop and phone resolve the address the same way (`resolveMainDocument`): a document the
destination source's tree lacks (a draft that creates it, or moves it to another area) comes from
the address's answer (`addressedDocument`). A review address is read the same way in its Work's
tree (`useDraftTreeVersion`): nothing about an address asks the server.

An empty (No Work) Editor selection lives in href-scoped history state, so Back/Forward and reload
keep it.

Route admission observes only its addressed draft's close lifecycle, never account-wide
Apply/Discard revisions: waking it for command progress rerenders the persistent project tree
before local feedback can paint.

Launching review on another document pushes history. On the current document, or adding or
removing `?item=`, it replaces the entry, so Back never toggles review.

An archived Work's chats stay live, and sending doesn't unarchive.

Goal edits submit one Work update on blur or when the editor unmounts. Leaving never waits for the
update; a failed goal update stays in the journal so Retry is available when the writer returns.
Command projection is the single optimistic read model for Work updates, and
account switches clear queued commands. Archive focus follows the Work to its destination tab and,
on refusal, returns to the origin tab if the user hasn't moved focus elsewhere.

## Navigation and chat

`routing/chat-navigation.tsx` is the single command seam for main: `openChat` navigates main to the
chat, `openNewChat` to `/chats`, main's new-chat composer, and `openChatRecents` to `/chats/recent`, Recent
chats (the band's clock door in Chat; in Write the home door opens Browse files). The side chooses its own chat only
through the chat slot (the side's picker, or a chat created from the side's composer). `display` is
the chat lane's page main shows (`new`, `chat-recents` or one thread), null when main holds no chat; `lastShownChatId` is the
chat slot (`readLastShownChat` in `client/project-shell/store.ts`). A chat created from `/chats`
takes main and its arrival fills the slot; one created from the side's composer fills the slot
and stays beside. A link or door to a page that
chat drafted opens its draft (`useLinkPlacement`), with or without a passage, and a passage door
lands in whichever pane the page opened in (draft editors don't register as passage targets yet,
so a draft opens at its top).

There is no chat index. The sidebar's Chats list (`shell/sidebar/ChatsBody.tsx`) is how chats are
found: a find field over the server's chat search (its results replace the list, with no
heading), then, with no heading, the scoped Work's chats, pinned first (a pin icon on each), most
urgent first; then "Other chats", folded by default (its open state is kept per browser tab with
the trees' folders), holding every other Work's chats, their pinned ones first, then newest first,
with a mark while folded when one of them waits on the writer or is working. Each chat is listed
once, and opening it never changes which Work it belongs to; all come from the project's thread
list (`chat-groups.ts`). The saved Work pick scopes the desktop sidebar, phone
drawer and side chat picker. None shows None, groups unbound chats first, and
shows no Work draft or Changes count. Opening a chat never changes the scope.
The composer reads the chat's own binding, independent of the sidebar.
A new chat starts with the sidebar's Work as a creation default; once created, the chat owns its binding.
Each created row renames in place, pins or unpins from
its ⋯ menu, and deletes with an Undo line in the list; a never-created chat acts as a ghost shell
(delete only — no rename, pin or overrides until the server creates it). The Undo line stays on screen until it
settles or is dismissed. Its place is the chat's home, its Work and whether it was pinned, not the
list it was clicked in: while a search is shown it sits in the results; otherwise in the scoped list
when its Work is the scope, else in "Other chats" (below the heading when that is folded). A group
holding the line is shown even when it has no other chat left (the last chat deleted, or another
tab deleting its Work). The API and the client state still call a pin `favorite` (`isFavorite`).

A chat delete belongs to the project, not the list (`shell/sidebar/chat-deletes.ts`, mounted by
`ChatDeleteProvider` in `ProjectView`): its notice survives switching the sidebar's source, closing
the phone's drawer and remounting the sidebar, and ends on the next delete, Dismiss, leaving the
project, signing out or a reload. The delete takes main to `/chats` and forgets it as the current
chat at once; the chat's unsent words move into New chat at once (`cleanDeletedChat` with `own-delete`),
and Undo moves them back into the chat's box (`restoreOwnDeletedChatWords`) and out of New chat at
the click. A chat whose creation was still in the chat-submission journal (its first message never
reached the server) comes back as it was: Undo writes its journal records back once the delete has
landed (written earlier, the create would land before the queued delete, which would then delete
it), so the chat is created and its message sent. One rule for both kinds: when the writer has typed
in New chat since the delete, New chat keeps the words, since taking them would take the writer's
typing, and its note stays and says where they are; a never-created chat gets all of them back
(its unsent messages re-recorded, its box text back in its box), so the note says the chat is back
with these words and a copy stays below. Undo's restore doesn't wait for the chat's creation the way
delete does: its delete is ahead of it on the lane, and a re-recorded create that failed would
hold the Undo line until the writer pressed Retry. Undo returns main to
the chat only if main is still on `/chats`, and the chat slot only if nothing has replaced it since. A
chat with a reply running asks first: the server stops the run in the delete and Undo can't
restart it. The delete and Undo's restore are command-driver kinds on the chat's lane
(`chat_delete`, `chat_restore` in `client/query/chat-commands.ts`), so an Undo made before the
delete reached the server is sent after it, and both survive a reload; the notice itself does not.
An Undo of a chat whose Work was deleted meanwhile is kept with that Work: the row stays struck
through and says the chat comes back when the Work is restored.
Undo opens the chat once the restore is in the command journal. While it sends,
the route shows a pending chat shell without starting snapshot reads or stream
subscriptions. A settled restore resets the chat's snapshot query rather than
invalidating it: a cached "deleted" error would read as proof the chat is gone when
it next mounts. Nothing lists
trashed chats; after a reload a deleted chat is reachable only by its address.

The displayed-chat variant is derived from the URL. Primary-list lookups may supply Work and
header projections but never decide the body identity or reject a subagent.

## Document review state

A document remembers its explicit Live choice or draft pin by document id per account
and project in session storage (`client/project-shell/document-views.ts`). A chapter
withdrawn from Live follows the draft that still holds it; otherwise its own choice
wins, with the [sidebar version](tree-version-state-machine.md) as the default. A Work
pick clears unrelated overrides while keeping draft-only chapters on their drafts.

Every document host (main, the side, the phone) has its own review (`DocumentReview.tsx`); its
Review changes is `useHostReviewMode`, read from main's address or the side's stored slot. Only a
host on screen reviews: a host that is not showing (the kept document, a closed side) keeps
its room binding but shows no review controls and writes no pin. That keeps one review per document, and Discard
writes into the issuing host's own editor, whose Undo takes it back.

Main's address and main's view stay in step (`use-draft-address-sync.ts`): an address arriving by
push, pop or load sets or drops the pin; after that the view writes the address by replace. The
side's view never writes the address. Launchers live in `review-launch.tsx`. Keep `PaintHold` and
the opened review's focus in the presenting container; a command adapter may request a launch but must
not manage focus or copy.

## Document admission

A bound document with no source is pending, never a path's occupant. An unsynced list or an error
doesn't prove absence.

The opening record is taken from main's host, not an intent or create path. It updates
the device's recents first, and the POST waits until the project's list has synced
(`whenListSynced`, `use-record-opened-document.ts`); a list that will not sync means no
POST. The side and the kept host
record no open.

`ProjectAddressDocument` only canonicalizes the address and publishes its admission issue; it
installs nothing. Main's host paints the document the address names.

Background review launch, paint hold and focus handoff stay with the presenting container; the
document host never invents a second review controller.

## Entry and offline

Child navigation and same-href history-state writes never reload the persistent loaders, which
permits warm offline editing, not cold offline boot. Project creation writes an account-scoped
creation record before navigating: it stands in for loader data while pending or failed and never
grants authority.

The basic `EditorView` is a static dependency of the project hosts, so a loaded empty workspace can
start local writing offline. Library intent and the creation form may warm workspace code but don't
preload the project route loader, which would repeat owner and shell-data reads.

## Related context

- [`pane-state-machine.md`](pane-state-machine.md): where an item opens and what each pane shows
- [`editor-document-lifecycle.md`](editor-document-lifecycle.md)
- [`resource-lifecycle-architecture.md`](resource-lifecycle-architecture.md)
- [`../mobile/.context/CONTEXT.md`](../mobile/.context/CONTEXT.md)
- [`../context/.context/CONTEXT.md`](../context/.context/CONTEXT.md)
