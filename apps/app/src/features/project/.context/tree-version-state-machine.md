# Sidebar version: the Live/Draft chip

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [sidebar version controls](../shell/sidebar/SourcesBody.tsx)
- [stored sidebar version](../../../client/project-shell/store.ts)
- [draft rows](../shell/sidebar/ChangesSource.tsx)

The sidebar's version chip (`TreeVersionChip` in [`SourcesBody.tsx`](../shell/sidebar/SourcesBody.tsx)) switches the Space,
attached Space, and Personal Space (`Your files`) trees between Live and the picked
Work's draft. Scratch and `~/.mars/` stay Live. The document chip uses the same menu
components, but changes only the page. See the [project shell rule](CONTEXT.md).

## State

- **Choice** (`live` | `draft`): kept per account and project in this browser tab and
  seeded from the device ([`client/project-shell/store.ts`](../../../client/project-shell/store.ts), `tree-version`). Only sidebar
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

- The Work's draft view is shared by the tree and actions targeting it.
  Trash restore, Scratch and account Agents stay Live.
- A chapter returned from Live into a draft follows that draft. Otherwise its
  explicit page choice wins over the sidebar. A sidebar file open clears that
  override on commit so it opens the sidebar's version; reload and pasted
  addresses don't. A row or address for a specific draft pins only the page.
- The page's version chip doesn't offer Live for a draft-only chapter. A
  sidebar version change returns pages on Live or the scoped draft to following
  the tree, not pages pinned to other drafts.
- An explicit Work pick takes its current default write mode, and clears
  unrelated pins except draft-only chapters. Loading the saved Work and editing
  a chat's write mode don't reset the sidebar. Show more in the sidebar
  explicitly selects Draft, even for the Work already picked.
- An archived or deleted Work stays picked until the writer changes it. Draft
  and its Scratch remain readable but don't take new edits; in-flight tree
  records still land while their source and draft survive.
- Copy writes the destination's shown version and reads the source's shown
  draft content with Live fallback.
- Sidebar Undo follows focus and the list/version that is showing, not the
  manuscript Undo stack. Delete has no extra Undo button. Restore from Trash
  doesn't enter tree history. Apply and Discard have their own Undo in the
  editor and result notice.
- A step with only closed owners keeps its place and is passed over until an
  owner reopens. A delete still in force that hides nothing also rests: hide
  its struck-through rows and pass over it until it hides something again.
  Restore, Undo and purge end a delete no longer in force.
