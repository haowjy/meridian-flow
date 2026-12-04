# features/project/context — contracts and architecture

Reference depth. Read the [AGENTS.md](../AGENTS.md) first.

## Link navigation versus editor admission

The ready Editor Work and Work-scoped documents carry their Work row id, including
No Work. Viewer reads and route matching use that ownership, never the host
Chat Work. Unresolved Editor Work cannot bootstrap Context or register a
removal host. Project-scoped files retain the Editor's Work context.

`ProjectDocumentNavigationAdapter` turns a known file identity into main's address before
content opens: every door opens in main. An ID absent from the in-memory resource projection
waits for one identity lookup; its available answer is consumed once by the destination.
The destination alone opens local content, admits the live room, and presents Retry. Read-only
Context files still open a viewer without joining a Live room. Closing or replacing a
destination discards its unconsumed answer.
Scratch documents open in main owned by their resolved Work, or by their lineage
(`rootThreadId` and the handle its URI spells) when they are a No Work chat's notes.
Uploads have no editor address: the adapter opens one in `UploadViewerDialog` (the read-only
viewers, a text upload's included), whichever pane the door is in. `useLinkPlacement` hands the
side placement to the adapter (`placeBeside`), which offers it only after its lookup, under the
open's own cancellation, so an upload never lands in the side. The resolved file's
Work authority overrides the invoking surface's Work; only project-scoped
files retain host Work context. Never add upload-specific navigation in Composer.

The replay has explicit waiting, complete and denied states (`resolveIn`: a node, "not there", or
"waiting for the list"). A host waits for the list to sync; waiting is never treated as missing.

What the list says about a document's removal reaches the coordinator through `applyRemovals`, which is
refused while removal is suspended or disposed.

## Tree ownership

A project's tree is an append-only list of records, replayed into a tree. The browser holds one
copy per list (Space, account, Work Scratch or lineage Scratch) in a `TreeListSession`, and is
the writer of its own records: `TreeActions` appends a create, rename, move, delete or restore to
the copy, the replay shows it at once, and the list's Loro room carries it to the server. Nothing waits on a
request, and nothing else remembers placement: sidebar, tabs, identity bar, pickers, mentions,
Recents, folder chips and Trash membership read `useProjectTreeViews` / `useProjectTrees`, which cut
the session's replay to a source. Only the Space list reads and writes a Work's draft when the
sidebar's Live/Draft toggle names one. Account and Scratch read and write Live ([sidebar version](../../.context/tree-version-state-machine.md)). The replay is computed once per change and the writer's
failures once per version, however many views read them.

The sources query gives each tree root its identity and address authority. A lineage can
be empty before its first model write creates the source. A chat's attachments come from
the separate uploads query; the Files menu uses the attachment id and path to Copy out.

A record carries the name the writer typed, whatever the siblings are called: a create or rename
beside a sibling of that name, and a move into a folder that shows it, make a twin (the replay's
rule 14; the later's path carries `~id`). A move carries no name. So whatever opens or focuses
what a write made goes by the node's id, or by `TreeActions.pathOf` (where it landed, read from
the replay; `create` returns it): the typed name's path reaches the plain twin. A walk down
folders reads every segment at folder level with `TreeView.findFolder` (`makeFolders` makes the
ones missing), as a link and the server read it: `findPath`'s last segment is a leaf, so a
document `Kael` answers there before the folder `Kael~dc40`. Every row naming a tree entry (the
sidebar, pickers, the @ menu, recents) and a chip show a twin's `~id` faintly after the name
(`EntryName`, with `twinSuffix` where only the address is at hand); tabs don't.

The server stamps `dropped` when a record needs a purged draft or a gone source. It comes
back as a settlement on the record; every replay leaves the record out, and the row says so (`core/project-tree/tree-bounces.ts`,
the tree's row feedback). A tree action returns what it made and is never refused.

The close of `AccountLifetime` releases the lists with the rest of the account's state.
## Visible Editor ownership

The address owns what main shows: `resolveMainDocument` finds its document by identity, then by
path, the same on desktop and phone. Main's tabs (`client/project-shell/main-tabs.ts`) follow the
address, never lead it: arriving at a document opens or selects its tab. Hosts mount their
documents in `PresentedDocuments` (`client/project-shell/presented-documents.ts`: places main, side and kept). Its
`documents` are main's and the side's only (main first): the removal coordinator
reads them to know what is on screen. Its `shown` list, every mounted document
newest on screen first, is where the desktop picks the kept host (an open tab only); the coordinator's close, Discard and removal paths `forget` a document there, which also
closes its tab, so its host unmounts. One document has at most one host, keyed `document:<id>` (`DocumentHost.tsx`), so a move
between main and the side doesn't remount it.

## Architecture

```text
ContextTreePanel / AgentsSource (desktop sidebar and the phone's drawer)
       ├─ useContextTree + ContextTreeBody (one source's rows, from its top or a folder)
       ├─ useProjectTreeViews (the replay, cut to sources)
       ├─ useCreateEntryForm
       ├─ useEntryInteraction
       │     └─ rename forms + move picker
       ├─ useDeleteContextEntries
       └─ ContextEntryActions (menus)
                     │
      useInlineEdit (components/ui, shared core)
                     │
          validateContextEntryName (pure: the codec, no sibling check)
```

Trash is the lists' replay: one entry per delete in force, a document deleted on its own or a
folder with what its delete took (an empty folder too), restored whole (`useTrashRows`). Which
entries exist, their names, places and what a folder took are the replay's, so a delete shows at
once and a restore leaves at once. The server adds only when it was deleted, by whom and how long it
stays (`GET /trash`, the `kept` of an entry), read when Trash first shows and again, after a list
change, while an entry has none. Trash is a sidebar source (`shell/sidebar/TrashSource.tsx`)
listing the entries newest first (one the server hasn't answered for is the newest) on `ListRow`s
that select and drag like the trees'. Held entries say so on their own rows and are left out
of Delete all. Its dialog freezes the eligible rows and names how many it will delete. On
confirmation those rows are crossed out until the purge lands, or become actionable again if
the purge couldn't remove them. A folder entry has no page yet (opening a deleted
folder is the design's later step): its menu and a drag restore it. A detached Space can be
restored from its menu or purged without affecting the target Space. A mount restore refreshes
Attached Spaces after the server acknowledges the tree edit, so the mount query cannot cache the
pre-restore list. A deleted document has its own address, `/spaces/<id>/trash/<documentId>`, and opens like any document: its row is current if the sidebar already shows Trash, and main shows `TrashedDocument`, the text read-only under a notice with Restore.
An uploaded file shows its card (name, type, size from the replay's blob) instead of text: the
server serves no file in Trash, so the card has no Download.
The notice's place, author and the tab's name come from the replay, so they read offline; the
date and retention come from the server's read of the document, else from the `kept` of its Trash
entry.
It takes no tab; the strip shows it as an untabbed chip, as it does an address that names nothing. Main follows the document out of Trash, whichever
Restore brought it back, by opening it in place. The record reads the server's Markdown,
serialized from the document's retained room, and composes `ReadOnlyViewerFrame` with `TextViewer`;
it never uses the live path-based read. Stable-ID navigation confirms a deleted document through
that endpoint before opening it. Every restore is a `restore` record appended to the list
(`DocumentTrashRestoreProvider`); the entry leaves the Trash snapshot at once, the replay owns the
document's return to the live tree.

`ContextViewerHost` selects one read-only surface through `previewKind`. A
tracked-classified viewer read renders as text in every host; collaborative
editing remains in `ContextDocumentHost`. URL-backed text previews use a
TanStack query so reopening a signed preview can reuse its read.
The viewer reads by document id (`GET /documents/:documentId/read`), never by path, and its
query is keyed by the same id: a rename or move elsewhere leaves the bytes on screen and
cannot make the read open another file. The server answers from the row's live text or
stored bytes; a draft view is never read here.

`RecentDocumentsLanding` (`../RecentDocumentsLanding.tsx`) is main when the address names no
document. It frames the shared `DocumentChoices` chooser (search, New document, Recently opened, and
the Files explorer) and opens picks in main. Main's header "Browse files" door (`showEditorRecents`)
reaches it.
The address requests a document; the displayed-props seam above decides what is visible
while admission is pending or blocked. The address includes a local-document history
pointer on `/editor`. Back returns to the document that was showing. Already on the chooser is a no-op.
Recording
is not the navigation adapter's job: the document row materializes after the
open intent, so a write there races persistence and is lost. Main's host
records once the document is in front of the writer, including a local draft. That
write lands in the account recents continuity record before the POST. A filed
document navigates by its readable address, a new document by the name the replay gives its node
(the empty path is the chooser). Scratch documents participate in Editor recents; Uploads have no
editor address and are not recorded.

## Reference pages

- [Presented documents and Editor lifecycle](presented-documents-and-editor-lifecycle.md) —
  hosts, removals, draft-only presentation and recovery.
- [Document identity bar](document-identity-bar.md) — identity chrome and the
  placement, rename, and repair contract.
- [Tree interactions](tree-interactions.md) — inline forms, entry actions,
  creation targeting, and tree invalidation.

## Downlinks

- [Server context domain](../../../../../../../apps/server/server/domains/context/AGENTS.md)
- [Desktop project shell](../../.context/CONTEXT.md)
- [Mobile project shell](../../mobile/.context/CONTEXT.md)

### Document path browsing

Resting crumbs are passive: project-menu acquisition mounts only when a crumb
opens. The source owns `own.crumbTrail(path, depth)`, including the exception for
an area not offered at the root; `own.openAt(path)` remains the full folder trail
used by placement. The first menu mounts with its final trail and highlight IDs.
Both trails come from `trailAlong(area, folders)` in `menu-tree.ts`; a folder
chip's menu uses `tree.trailInside(folderId)`, the trail that ends inside that folder. A
drill-in menu keeps only the ids of the folders entered and reads its trail from
`trailInside` on every render, so a renamed or moved folder shows its current name and place;
a deleted one leaves the menu in the deepest entered folder that still exists.

### Composer folder chip menu

`FolderMenu` is for unsent folder chips in the composer. The project's replay
(`useProjectTrees`) finds the folder by ID, so the menu opens at its current
location even after a rename or move. `FolderMenuContext` gives the composer
its project and document destination. A folder the menu can no longer reach
says "This folder is no longer available." Sent chips and Editor links use the
[workspace's folder destination](../../.context/pane-state-machine.md#folder-links)
instead.
`DocumentIdentityBar` portals one non-wrapping line of chips into the toolbar row's
state slot (`DocumentStatePortal`), and a review's `ReviewBar` takes the formatting
toolbar's place through `DocumentToolbarPortal`. Only a line too narrow for the review
controls even alone gives up, in order (`fitReviewLine`, `review-line.css`): the short
count and tighter gaps, then the count, then (a finger only) the stepper. Under a coarse
pointer every control in the identity row owns a 44px square (`document-identity-row.css`);
horizontal hit areas are exactly the visible box, and gaps stay unclaimed.

A move or rename shows no link-update note: the browser's copy of a list has no move receipt
to carry a link count ([tree-interactions](tree-interactions.md)).

## External-file drops and pending imports

A context tree mounts one drop scope for both row moves and external files. The entry route keeps the canonical folder target and move verdicts; the file route captures that same target for import admission. Window-level drop prevention remains active while either route can accept the drag.

Imports add only a temporary root row until reveal. Pending roots have no node id or URI and reserve no names; every revealed node comes from the replay.
