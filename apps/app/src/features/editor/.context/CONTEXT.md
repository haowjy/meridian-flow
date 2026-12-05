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
The toolbar shares the prose edge; identity chrome is pane-wide.
The prose DOM owns its gutter and the past-the-end reserve, so clicks on
the reserve still reach the same caret logic. Measured chrome is clipped by
the manuscript pane; viewport coordinates belong to pointer input and Radix
point anchors. A missing anchor removes the surface, not a zero rectangle.

## Comments and the gutter

Comment marks and cards share hover and selection through the mounted
link surface. Don't subscribe geometry to that state. Measure the
ProseMirror layout and link identities instead. When a document has open
comments (anchored or unlinked), `editor-column.ts` reserves the comment
column beside the prose (`data-comments-column`), shifting prose left
from centered; nothing renders over the prose. On narrow panes where
prose plus the column exceeds the pane width, prose keeps its minimum
width (`28rem` / 448px, capped to `100cqi - 5rem` on phones so lines
still wrap on screen) and the manuscript pane scrolls horizontally while
the toolbar stays put. In change review, the Apply and Discard controls
take the first slot beyond the prose edge and comment cards sit beyond
them. Open unlinked comments fold into one card at the top of the margin,
collapsed by default, and resolved threads live only in the Comments
list. Refresh the comment list from server `comments-hint` wakes, not
from local DOM edits: edits precede the save, while anchor geometry
still remeasures on DOM edits.

## Scope and catalogs

Read a Scratch holder's Work or No Work lineage from its tree, not route
?work, remembered Work or baseUri. Unresolved isn't a scope fallback.
Mounts use the target Space's Live scope, not the consuming Space's Work.
A draft holder can be known by its review row before Live lists it. Keep
scope out of mount identity: moving a holder must not lose its editor or Undo.
Completion reads the resolver's catalog through live getters, so locale
and catalog changes don't remount the editor.

## Note attachment

Opening Attach note never writes a file. Picking and creating both use the
chapter's Live or Draft tree, even when the sidebar shows a different
version. A new Draft note opens with its known Draft item key; waiting for
the change list to discover it would send the writer to a note that doesn't
exist in Live.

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
