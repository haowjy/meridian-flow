# Presented documents and Editor lifecycle

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [host lifetime](../DocumentHost.tsx)
- [presentation scope](../document-presentation.ts)
- [editor admission](../ContextDocumentHost.tsx)
- [close and removal](../ProjectContextRemovalController.tsx)

## Tree projection

Use replay standing for the removal observer, route and editor. Don't poll or
treat a waiting list as missing. A document withdrawn from Live into a draft
isn't removed: its pane binds the fork and the main address follows by id.
A read of the current path must not displace that identity.

## Presented documents

Address continuity belongs to the history entry; view changes on removal to
the removal coordinator; text durability to the account's session registry.
Keep one host per document id across pane swaps and an unchanged session
boundary across rename or move. A hidden mount can keep its room without
being a presented target or writing review state. A note popout mounts with
`place="popout"`: it skips `PresentedDocuments` registration, provides
`PanePlaceContext` as `null` so main or side review state cannot leak into it,
and uses `POPOUT_DOCUMENT_PRESENTATION` (formatting toolbar on, no comments/references bar). Skipping
`PresentedDocuments` is safe because `PresentedDocuments` tracks only the two
pane slots (`main` and `side`) for main-route removal redirects, tab closing,
and recents patching — none of which apply to a floating popout. Removal still
reaches an open popout note because its `SessionEditor` watches its room reset
(`disposition: "removed"`) and project replay standing directly (showing the
in-Trash status and read-only state), while `NotePopoutHost` tracks the project
tree for title and descriptor updates.

A local create opens by its final identity before the server hears of it.
A Draft create can show a provisional tree row at once but must wait for the
server-assigned draft item address. A draft-only document should open if the
draft replay has it, even when its review row is missing or stale.

## Editor versus chat resources

Scratch can open in main under its own Work or No Work lineage. Uploads have
no Editor address; open their viewer from the destination adapter, not via a
Composer-only route. Eligibility must also hold at bootstrap and after a
standing change, not just when deciding which rows to show.

## Tree observation

Read one replay projection per scheme set, not a separate recursive tree for
each picker or view. Apply observed removals in a batch across presented views,
recents and retained sessions.

### Removed documents

The writer's own delete or draft-only Discard replaces main's removed entry
through Recently opened or Browse files; a removal elsewhere keeps the address
in its removed/Trash state ([Existence and Removal][existence]). A package
deletion, a purge, or a detach of the Space holding the document leaves the
project's trees with nothing to show, so main leaves it the same way. Don't add an
attribution toast for a remote removal: the Trash view already shows who removed
it and Restore, and a tab toast gave the writer nothing to act on while
requiring an otherwise unused attribution record. A Discard of edits doesn't
delete the document, and a delete can release a view without deleting its
[copy](../../.context/resource-lifecycle-architecture.md).

### Multi-Work review representations

A draft-only page doesn't offer Live. Changing the sidebar Work doesn't abandon a
draft-only chapter (dropping its
draft pin can close its tab). Use both its draft row and the Live tree to
determine whether it exists only there: a stale review row after Apply must not
close the live page.

[existence]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/existence-and-removal.md#removals
