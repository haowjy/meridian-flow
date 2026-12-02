# Link system contracts

## Gestures

Click follows (external in a new tab with `noopener,noreferrer`, internal in the
same pane through the registered navigator). Middle or Ctrl/Cmd+click follows the
same way. Alt+click, Shift+click, or a press that travelled 4px or more places the
caret. A click with no navigator, or on an unclassifiable href, places the caret.
Enter or Alt+Enter on a followable link follows. Ctrl+K opens the form, and the
context-menu key or Shift+F10 opens the link menu without navigating.

Every follow cancels native navigation on `click` and `auxclick` alike (middle click
is the path where a raw href would reach the browser's own resolution) and puts the
selection back where the press found it. A press before the answer arrives still
follows.

`MeridianLink` configures TipTap against the classifier because TipTap's stock
allow-list drops old internal hrefs on parse and its autolink would rewrite
`chapter-213.md` into an external `.md` site.

## Assigning refs

Producers assign a stored link's `ref` without parsing or the network: `@` rows
write `doc:<id>` or a minted ahead ref; Ctrl+K and menu edits assign a picked
document's ref, else assign fresh against the local index (an unchanged destination
keeps its attrs); any paste lacking a ref is assigned once in `transformPasted`,
links and picture sources alike. A missing or incomplete index is safe because an
ahead ref minted for an occupied address binds to its occupant server-side. A typed link to a
draft-only file remains an ahead ref until its target arrives in Live.

A link surface that outlives a keystroke holds a `LinkAnchor` and re-reads the mark
by attributes, so a link replaced or retargeted by a peer closes the surface rather
than re-aiming it.

## Folder links

Press, Enter and the link menu's Open all go through `followLinkFrom`.
It hands the link to the registered navigator; a resolved folder opens by ID
at the [workspace's folder destination](../../../../features/project/.context/pane-state-machine.md#folder-links).
`LinkSurface` does not open a separate menu for folders.

## Chips for stored files

A dropped file is a plain Markdown link with a `doc:` ref, minted by the client before
the file exists. What the chip says is drawn, never stored (`link-chip.ts`'s
`linkChipDetail`, `link-mark-view.ts`):

- The uploader's own tab reads the upload store (`core/uploads/upload-store.ts`), keyed by
  the id the ref names: progress, and a failure. The store is module-wide, so an upload
  outlives the editor that started it, and it owns the take-back rule for every upload chip
  and picture slot (its header). `file-drop/FileDropExtension.ts` only reports which `doc:`
  ids the text still links to.
- Another tab hears the upload over presence (`upload-presence.ts`), which reports it into
  the same store, and draws "Uploading" from there. The server knows nothing of a send in
  progress: it answers `gone` for a ref that names nothing yet. So the answer cache's `read`
  says nothing for a `doc:` ref while `uploads.of` has an upload for it, and every reader (the
  chip, the hint, the menu, a click) waits on the upload instead of calling the file gone. A chip pasted into another document in the
  same tab draws the same upload and keeps it sending (the store counts any mounted surface's text).
  In another tab's other document, or after the sending tab closed, it reads gone until the file
  lands.
- A document answer carries `file` (type, MIME type, size) for a stored file, from the
  resolve route. The local index knows type and MIME but not size, so a stored file's chip
  asks the server once. The detail row is `PDF, 2.4 MB`; a picture's chip carries none.
- A chip named like a host (`notes.zip`, `a.io`) must not be rewritten into a website:
  placement sets `preventAutolink` and no `uiEvent: "drop"` (TipTap's paste rules read that
  as an outside drop and linkify the range).
