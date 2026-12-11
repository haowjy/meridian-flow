# Editor host contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [session binding](../SessionEditor.tsx)
- [layout and paint](../EditorSurfaceFrame.tsx)
- [chrome scope](../EditorChromeHost.tsx)
- [surface policy](../editor-scope.tsx)
- [connection feedback](../SyncStatus.tsx)

## Boundary and geometry

One editor binds one room. Keep visible outcomes in the chrome registry;
project-aware runtimes supply ports rather than their own surfaces.
The toolbar and identity chrome are pane-wide.
The prose DOM owns its gutter and the past-the-end reserve, so clicks on
the reserve still reach the same caret logic. Measured chrome is clipped by
the manuscript pane; viewport coordinates belong to pointer input and Radix
point anchors. A missing anchor removes the surface, not a zero rectangle.

## Comments and the gutter

Comment marks and cards share hover and selection through the mounted
link surface. Don't subscribe geometry to that state. Measure the
ProseMirror layout and link identities instead. When a document has open
passage comments, `editor-column.ts` sets `data-comments-margin="open"` on the
scroll pane when the right column is open and omits the attribute when folded;
there is never sideways scroll.
When `open`, prose shifts left to reserve the margin beside it (and
narrows on narrow panes rather than overflowing, reserving
`clamp(9.5rem, 38cqi, 19rem)` so prose stays at a readable minimum width
with zero overlap). When folded, comments leave pure centered paper (no folded
margin markers). The toolbar's paired `Comments | References` toggle shares this
right-side column (`data-comments-margin="open"` when either mode is open;
clicking the active toggle folds the column closed to pure paper). In `References`
mode, a full-height scrollable list of compact inline preview cards occupies the
same margin space: clicking a card locates the reference in the chapter, and its
header icon button opens or creates the target (no floating hover popups; prose
pills keep the floating `LinkPreviewCard` on hover).
`useCommentMarginState` owns both `viewMode` (`writing` / `review` / `clean`)
and `rightColumnMode`, so opening or starting a comment from `Clean prose`
switches back to `Writing` cleanly. The remembered open/folded
choice (per device) applies only in panes wide enough for prose plus margin
(`>= 800px`); narrower panes (such as Chat's side editor or a 1024px window
with the sidebar open) always start folded and keep any manual unfold local to
that pane. Only explicit fold/unfold
actions resize the prose; placing the caret in a highlighted passage while
folded must not unfold the margin. In change review, the Apply and Discard
controls take the first slot beyond the prose edge and comment cards sit
beyond them. Whole-chapter comments and comments whose passage was deleted
(quoting their words) render below the last line of prose in the chapter
comments section, after `.ProseMirror`'s `pb-24` bottom inset (short chapters
still fill the first screen via `min-h-full`), under a "Comments" heading with
Filter (Open/Resolved/All) and Sort (Newest/Oldest) icon buttons and a framed
comment box at the top ("Comment on this chapter" for chapters, "Comment on
this note" for `.context/` notes; the toolbar comments button likewise reads
"Note comments" on notes). Local
deletion of marked text in ProseMirror immediately moves an anchored comment into that
section (and Undo returns it to the margin) without waiting for the server
`comments-hint` wake; classification waits until the chapter room has hydrated so
anchored comments never flash below the text. Add comment with an empty cursor
comments on the word under it; on an empty line it focuses that box. Add comment
on any selected passage always starts a new thread, even over existing comments
or links. The
new-comment box registers an editor chrome layer (`dismissal: "self"`), so the right-click menu
closing behind it doesn't hand the caret back to the prose (which blurred
the empty box and closed it), while an open `@` menu inside the box still handles Escape first.
In-progress comment, chapter, and reply drafts live in `comment-drafts.ts` as composer snapshots
so switching Write ↔ Chat or folding the margin keeps typed text and reference pills, and all
three boxes share `CommentComposer` over `useComposerEditor` (Enter sends, Shift+Enter grows the
box, Escape closes an open `@` menu first, then closes only when empty). The toolbar count shows open threads only. Refresh the comment list
from server `comments-hint` wakes, not from local DOM edits: edits precede
the save, while anchor geometry and local attachment still track ProseMirror
edits.

## Scope and catalogs

Read a Scratch holder's Work or No Work lineage from its tree, not route
?work, remembered Work or baseUri. Unresolved isn't a scope fallback.
Mounts use the target Space's Live scope, not the consuming Space's Work.
A draft holder can be known by its review row before Live lists it. Keep
scope out of mount identity: moving a holder must not lose its editor or Undo.
Completion reads the resolver's catalog through live getters, so locale
and catalog changes don't remount the editor.

## Link and note picker

Opening the unified link picker never writes a file. Picking and creating
notes (`.context/`) or documents both use the chapter's Live or Draft tree,
even when the sidebar shows a different version. A new Draft target opens with
its known Draft item key; waiting for the change list to discover it would send
the writer to a file that doesn't exist in Live. On desktop, notes opened from
panes open in the floating popout (not as tabs, and outside the editor margin),
while left-sidebar clicks, Cmd/Ctrl-click background tabs, "Open in editor",
and draft review targets use the panes (see
[pane state machine](../../project/.context/pane-state-machine.md)). Every page's status pill always has a notes half (`NotesPill`), set apart by a divider: it names the last note opened from that page and brings the popout forward on it, or reads "Notes" and opens the popout on its home tab, minimized, behind or detached alike. Its hover lists the page's linked notes from References and any other open notes. The popout's home tab is its first tab (reusing `BandIconButton` + `Home` from `MainHeader`) and lists notes referenced by the visible document (registered by `SessionEditor` into `NotePopoutProvider` so `useChapterReferences` runs once) followed by notes in that document's folder `.context/` using the shared `ReferenceCard`, with a New note button that creates in that folder's `.context/` without inserting a link; with no document on screen it lists recently opened notes and all space notes grouped by folder, creating at top-level `.context/`. The editor's scroll pane is its own stacking layer (`isolate` in
`EditorSurfaceFrame`): nothing inside it, whatever its z-index, can cover chrome
outside it such as the status pill or the deleted-comment notice. Z-indexes inside
the pane only order things within the pane. Margin panels size to their content
and catch pointer events only where they draw, so the margin stays live editor
surface. Minimize
hides the popout and keeps its notes and current note; the notes live only in a
page's pill, so with no document on screen nothing shows until one is (owner's
call: notes belong with the editor, and a stand-in pill pinned to the window
corner covered other panes' controls). Only the popout itself drops the word count
(`DocumentPresentation.wordCount`), so a note never shows a pill inside it.

## Review and paint continuity

The presenting host owns review; EditorView doesn't track a second version.
See [draft review](../../draft-review/.context/draft-review.md). Same-entry
URL replacement must not compete with editor anchor navigation through
router scroll restoration. Word count and other selection consumers use
selection.ranges: from and to for a CellSelection cover only its head cell.

## Schema fence and first paint

A fence updates live editability without remounting. A schema-stale reset
instead unmounts the room; see the [schema fence probe](qa/editor-notices.md).
The fence reports editing paused, not removed text. Wait for local content
or first server sync before cold paint; don't show an empty chapter that
then fills. The timeout permits degraded display, not upload authority.
