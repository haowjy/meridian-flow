# Sidebar version: the Live/Draft chip

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [sidebar version controls](../shell/sidebar/SourcesBody.tsx)
- [stored sidebar version](../../../client/project-shell/store.ts)
- [draft rows](../shell/sidebar/ChangesSource.tsx)

The sidebar Live/Draft chip applies to Space, attached Space, and Personal Space
trees (Scratch and `~/.mars/` stay Live; see [The File Tree][file-tree] and
[project shell](CONTEXT.md)).

## State

- **Choice** (`live` | `draft`): per account and project in this browser tab,
  seeded from the device. Only sidebar version commands, explicit Work picks and
  the draft dock's Show more write it.
- **Offered**: the picked Work's draft catalog is loaded, or the draft has
  pending changes. No picked Work offers no draft.
- **Showing**: Draft when offered and chosen, otherwise Live. Losing the offer
  never changes the stored choice.
- **Page version**: the sidebar choice is the default; a document's explicit Live
  choice or draft pin belongs to the document, not the tree.
- **Per-source Files/Changes view** (`files` | `changes`): per account, project,
  and draftable source (`space`, `personal`, `mount:<nodeId>`) in this browser
  tab, seeded from the device. `Changes` is stored as the Work that had it open, so
  picking another Work opens on `Files` with no reset step. Shown whenever a named
  Work is picked (under None only `Files` shows). The switch is the header's last
  action in both views, so it stays put when the actions beside it change. Applying or discarding the last change leaves the writer
  on `Changes` with its notice and empty state rather than switching back to
  `Files`. In `Files`, changed files and every ancestor folder above them
  highlight in jade (colour only, on both Draft and Live; on Live only files
  that exist in Live can be highlighted).

[file-tree]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/file-tree.md#one-livedraft-toggle-for-the-whole-sidebar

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

- Actions targeting the tree share the Work's draft view; Trash restore, Scratch
  and account Agents stay Live.
- A chapter returned from Live into a draft follows that draft. Otherwise its
  explicit page choice wins over the sidebar; a sidebar file open clears that
  override on commit (reload and pasted addresses don't), and a draft-specific
  row or address pins only the page.
- A sidebar version change returns pages on Live or the scoped draft to
  following the tree, not pages pinned to other drafts. An explicit Work pick
  takes its current default write mode and clears pins on other Works' drafts
  except draft-only chapters; a page pinned to any draft of the picked Work
  keeps it. Loading the saved Work or editing a chat's write mode
  never resets the sidebar. The page chip doesn't offer Live for a draft-only
  chapter.
- An archived or deleted Work stays picked until changed. Its draft and Scratch
  stay readable but take no new edits; in-flight tree records still land while
  their source and draft survive.
- Copy writes the destination's shown version and reads the source's shown
  draft content with Live fallback.
- Sidebar Undo is focus- and view-scoped, not the manuscript stack ([Undo][undo]).
  Delete has no extra Undo button, Restore from Trash doesn't enter tree history,
  and Apply and Discard keep their own Undo in the editor and result notice. A
  step with only closed owners keeps its place and is passed over until an owner
  reopens. A delete
  still in force that hides nothing also rests: pass over it until it hides
  something again. Restore, Undo and purge end a delete no longer in force.

[undo]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/undo.md#which-undo-does-what
