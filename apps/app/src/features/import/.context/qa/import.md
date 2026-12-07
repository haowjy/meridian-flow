# Import

Use the [notes-folder fixtures](../../../../../../server/server/domains/import/__fixtures__) for links
and properties. To interrupt upload at a known point, wrap `XMLHttpRequest.prototype.send` so
`POST …/imports/<id>/files` fails after N requests. Reload or Continue against the same import:

- Edit a received file and an awaiting file. The former keeps uploaded bytes and marks “Edited
  after upload”; the latter sends once and retains its “Changed” mark across retries. Repick a
  copy with later modified times and some paths missing, then return to the original folder:
  the missing paths may now send; already-received bytes must not.
- Fail `POST …/picked` once with 500 while a second batch sends. The batch finishes but the
  final batch waits for Retry. Repeat with 400: the report drops and upload completes. Suspend
  `File.arrayBuffer()` for one received file or `slice(0, 1)` for one awaiting file: at 30 s
  it counts as unreadable, and the upload lock and beforeunload hold must release.
- In two windows, keep A's sends slow and start B's `navigator.locks.query()` sampling at
  20 ms before A picks the folder. Use a document-start MutationObserver for B's card.
  `import-upload:<id>` must not lapse from first appearance until A settles. B never flashes
  Upload paused while A holds it. Close A: Continue appears within the next two-second refresh.
  Reload A mid-upload without another owner: its first render is Upload paused.
- Lose the create response and return an empty open list. Restore transport and Retry with the
  original ID; an unrelated 4xx must not discard the held selection. Race Stop vs reveal:
  no visible children before reveal, never a partial tree.
- Import a six-byte DOCX header, a 500-byte truncation of a valid DOCX, random bytes named
  `binary.md`, HTML, and invalid UTF-8. Distinguish retained files with exact extensions from
  good Markdown, DOCX and Chinese text documents. Seed a real document `binary` beside
  `binary.md` and check links bind to each separately.
- Reorder an existing child in one Knowledge folder to make it manual; leave an otherwise
  identical folder in default order. Import 100+ files and a nested folder into both:
  manual arrivals take ranks above the prior maximum, nested children start unranked, and
  default arrivals sort by name. Check exported order, not just pending placement.

For the large run generate 3,219 files and 1,207 folders with
`node --import tsx apps/server/scripts/build-import-performance-fixture.ts <output-dir>`. Use the real browser
organizer. Time selection → organizing (<60 s), organizing → all prepared (<5 s), and
all prepared → `revealed_at` (<300 ms) separately. Record batch count and unrelated-route p95.
