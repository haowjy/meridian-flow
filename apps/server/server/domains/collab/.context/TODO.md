# collab TODO

- Measure paths outside a command that hold a pooled connection while acquiring
  another (inside one, `assertOutsideCommandTransaction` refuses it in dev and test). Restructure
  on demonstrated pool exhaustion; preserve lock order.
- `domain/markdown-document.ts`: evaluate replacing the constrained code schema
  with one shared schema and presentation/input policy ([#212]). Until a safe
  conversion exists, retain the document/code rename guard so normalization
  cannot delete existing content.
- Works mutation boundary (`projects/adapters/work-projection-mutation.ts`):
  determine what remains of [#931].
- A purged draft's fork Join answers `document-unknown` and retries until the tab closes it.
  At sign-out an unacknowledged local copy can make the wait refuse. A purged-draft tombstone
  would let the server end the fork room rather than invite another Join.
- The press's `saveLoadedForks`: a fork's first words, still on its save debounce, are in no
  `document_forks` row and in no snapshot `rooms.read` copies inside a transaction
  (`copyInTransaction`), so the press flushes loaded forks before its transaction. Dropping it
  needs the press to read loaded rooms, or a fork's row and snapshot written with its first write.
[#212]: https://github.com/haowjy/meridian-flow/issues/212
[#931]: https://github.com/haowjy/meridian-flow/issues/931
