# Sidebar version: the Live/Draft chip

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [sidebar version controls](../shell/sidebar/SourcesBody.tsx)
- [stored sidebar version](../../../client/project-shell/store.ts)
- [draft rows](../shell/sidebar/ChangesSource.tsx)

The sidebar Live/Draft chip applies to Space, attached Space, and Personal Space
trees (Scratch and `~/.mars/` stay Live; see [The File Tree][file-tree] and
[project shell](CONTEXT.md)). Losing the draft offer never changes the stored
choice, and a document's explicit page override belongs to the document, not the
tree.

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

- A chapter returned from Live into a draft follows that draft. Otherwise its
  explicit page choice wins over the sidebar; a sidebar file open clears that
  override on commit (reload and pasted addresses don't), and a draft-specific
  row or address pins only the page.
- A sidebar version change returns pages on Live or the scoped draft to
  following the tree, not pages pinned to other drafts. An explicit Work pick
  takes its current default write mode and clears unrelated pins except
  draft-only chapters; loading the saved Work or editing a chat's write mode
  never resets the sidebar.
- An archived or deleted Work stays picked until changed; in-flight tree
  records still land while their source and draft survive.
- Copy writes the destination's shown version and reads the source's shown
  draft content with Live fallback.
- Sidebar Undo is focus- and view-scoped ([Undo][undo]); a step with only closed
  owners keeps its place and is passed over until an owner reopens. A delete
  still in force that hides nothing also rests: hide its struck-through rows and
  pass over it until it hides something again. Restore, Undo and purge end a
  delete no longer in force.

[undo]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/undo.md#which-undo-does-what
