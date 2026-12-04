# Document authority and schema admission

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [first text and replacement](../domain/markdown-document.ts)
- [room writes](../adapters/drizzle-agent-room.ts)
- [schema admission](../rooms/postgres-document-rooms.ts)
- [write seam](../composition.ts)

Room snapshots are the durable text, not a projection. A room with no rows reads empty;
creating a document with no text needs no repair. A draft-only document starts over empty Live.
A save need not rewrite a row whose committed version already covers the room's copy.

## First text and replacement

Seed only an empty room under the owner key. Copy and import can encode a bulk seed
before the transaction and install it at new IDs; no other writer can reach those rooms
yet. The caller refreshes projections after commit.

Use [`domain/markdown-document.ts`](../domain/markdown-document.ts) and the persisted filetype for reads and replacements.
A whole-file write follows the authorized ID, not the new occupant of its old address.
Take the owner's key before reading the destination room; bind links and align the
replacement against that same copy. Rebuilding the room instead would lose the unchanged
blocks' IDs and attribution. Code uses the constrained schema and returns raw text.

Keep link scope snapshots operation-local, bound to the holder and reader, and prepare
references before synchronous serialization. Parse alone does not assign identities.
Space ZIP export spells from a Live scope and preserves wiki literals; publishing uses
a closed snapshot scope and never opens a Live one. Version and text come from the same cut.

## Removal

Deletion keeps room rows for Restore; purge releases them. If a model call already holds
the removed document's identity, a returned edit can report the removal and its author.
A path that no longer resolves is still not-found. A removal does not turn into a retry
just because the caller was writing or undoing.

## Schema admission

A schema patch difference does not gate Join, and a rolled-back server must never lower
the document's saved schema stamp. An unsupported stored major currently refuses Join;
build a recovery path before using a major bump on writer data
([#94](https://github.com/haowjy/meridian-flow/issues/94)).
