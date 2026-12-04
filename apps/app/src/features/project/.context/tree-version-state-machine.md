# Sidebar version: the Live/Draft chip

The sidebar's version chip (`TreeVersionChip` in `SourcesBody.tsx`) switches the Space,
attached Space, and Personal Space (`Your files`) trees between Live and the picked
Work's draft. Scratch and `~/.mars/` stay Live. The document chip uses the same menu
components, but changes only the page. See the [project shell rule](CONTEXT.md).

## State

- **Choice** (`live` | `draft`): kept per account and project in this browser tab and
  seeded from the device (`client/project-shell/store.ts`, `tree-version`). Only sidebar
  version commands, explicit Work picks, and the draft dock's Show more reveal write it.
- **Offered**: the picked Work has a draft that can be shown: its draft catalog is loaded,
  or the draft has pending changes. With no picked Work there is no draft to show.
- **Showing**: Draft when offered and choice is Draft, otherwise Live. Losing the draft
  offer doesn't change the stored choice.
- **Page version**: the sidebar choice is the default. A document can instead remember
  an explicit Live choice or a draft pin. That override belongs to the document, not the tree.

```mermaid
stateDiagram-v2
    [*] --> Live: no saved choice
    state "Draft chosen, Live shown" as ShownLive
    Live --> Draft: pick Draft, pick a Work that defaults to Draft, or Show more in the sidebar
    Draft --> Live: pick sidebar Live, delete the selected draft, or pick an Auto-apply Work or None
    Draft --> ShownLive: draft stops being offered
    ShownLive --> Draft: draft is offered again
    ShownLive --> Live: pick an Auto-apply Work or None
```

## Rules

- On **Draft** the sidebar's Space, attached Space, and Personal Space (`Your files`) trees show the Work's view,
  replayed in the browser (`TreeListSession.replay(view)`), and every `TreeActions` record carries
  the Work's draft as `draft`. On **Live** they are live. Trash restore stays live: Trash lists
  live's Trash.
- **One rule for a page's version** (`shownDraft`, `views.ts`), read by the
  paint, address sync and tab opener: a chapter withdrawn from Live follows the
  draft that still holds it. Otherwise a page override wins, then the sidebar's
  choice. Draft can open an unchanged document on that draft, ready for a first
  edit. For an attached document, its own Space's list answers where it stands;
  the sidebar's Work and version still belong to the host Space.
- A tree row opens the sidebar's version. A regular file open carries `fromSidebar`
  to the navigation adapter: it drops any carried draft or review address state and
  clears the document's own Live or Draft choice once the open commits. That lets an
  unchanged file in Draft open ready for a first draft edit. A plain pasted address
  or reload is not a sidebar open and keeps an explicit Live choice.
- A row for a specific draft opens that draft. Opening one from the tree, a Changes row,
  the chat's dock or a review link pins that document. An admitted draft address also pins
  the document. Neither changes the sidebar's Work or version.
- **Readers behind an action read the view it writes:** the move menus, the destination picker,
  Scratch's trees, the folder menu, the identity bar's commit and a linked document's create read
  `useTreeVersion()`. The Work's `TreeVersion` is one value per draft (`draftTreeVersion`).
- **Two chips, two jobs.** The page's version chip switches only that document's
  override and doesn't offer Live for a draft-only chapter. The sidebar chip
  changes the tree and brings pages that show Live or the scoped draft back to
  following the tree. Pins to other drafts stay. Create and delete Work drafts from
  the sidebar chip. A chip is neutral with a jade dot for Live while a draft waits,
  jade for Draft. In the Live tree a jade dot marks each row the Work changes.
- **A Work pick** uses that Work's current default AI write mode as the starting tree
  choice: Live for Auto-apply or None, Draft for Draft. It clears page overrides
  except pins to the selected draft and pins to draft-only chapters (`enterScope`).
  Picking a different draft in the sidebar applies the same pin rule, then selects Draft.
  **Show more in the sidebar** in the chat's draft dock selects Draft even if that
  Work is already picked.
  Loading the saved Work on reload doesn't change a saved choice. Editing a chat's
  AI write mode may change the default it saves for its Work; an already picked
  Work's tree does not follow that update. The Work chip's count and the Changes
  sections come from the picked Work. None has no scoped changes.
- **An archived or deleted Work stays picked** (`use-work-scope.ts`): only the writer's pick
  changes the scope, here or on another device. The chip says Archived or Deleted with Unarchive
  or Restore in its menu. An archived or deleted Work's Draft view reads but offers no tree
  changes or New document. Its Scratch on Live also reads but offers no change. A tab's
  update already on its way still lands while its draft and source are kept. The pick follows
  a lifecycle change made elsewhere at once: the
  server wakes the Works list with the Work's `draft-hint`.
- Copy uses the destination tree shown by the toggle: on Draft it creates the copy in the
  Work's draft on Space, Personal Space (`Your files`), and editable attached Space lists. A source in Draft reads its draft content
  where it has any, otherwise live content.
- **⌘Z/Ctrl+Z follows focus.** In the sidebar it takes back the latest create, move, rename or
  delete in the source and view on screen (`core/project-tree/tree-undo.ts`); in the editor it
  uses the editor's history. Tree rows and page delete notices offer no Undo for these edits.
  To get a deleted item back without the shortcut, restore it from Trash. Restore offers no
  Undo and never enters the sidebar stack. Apply and Discard offer Undo in their result
  notice and the editor, not in the tree. The sidebar keeps record ids per list copy in memory;
  a reload empties it.
- **A step that waits for a closed owner keeps its place.** A tree step whose every record would
  change such an owner's notes goes back where it was, with nothing said on its rows. A press passes over it while every
  owner it waits for is closed (`waitsForClosed`) and takes the step before it; once one reopens,
  the next press takes it. Closed is read in the tab at each press (`useClosedOwners`).
- **A delete that hides nothing rests.** A delete's step whose records are in force but hide
  nothing now (an Apply brought back what it took, or a create keeps its folder standing) keeps its
  place too: a press passes over it and its struck-through rows disappear (`rests`), until it hides something
  again. A notice line away from the rows ends as it starts to rest (`onEnd`). Only a record no
  longer in force (restored, undone, purged) ends it (`endWhenRestored`).

A wrong edit here shows one tree in the sidebar while actions write into another.
