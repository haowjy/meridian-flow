# Upload-first import protocol

## Phase boundary

Keep upload and organization separate. The browser supplies selection and
bytes, never hashes or classification at admission. The organizer uses
verified receipts and owns planning, conversion and reveal. Its wake is a
hint; durable rows own progress. Do not reintroduce browser planning, landing
receipts, or visible placeholder rows.

## Identity and admission

An import ID is a permanent tombstone, even after project deletion and entry
retention. A known replay uses the exact selection fingerprint and runs before
checking today's destination or limit. Create takes the account and project
keys because the open-import limit crosses projects; the unique import ID
settles cross-account conflicts.

## Upload receipts

Files upload directly to object storage via signed PUTs (`POST …/files/start`), then receipt in
`POST …/files`. Every start mints a fresh `incoming/imports/` key so the bucket `incoming/`
lifecycle rule expires abandoned PUTs; receipt seals it into a fresh server-only `imports/` key
with the same rules as chat uploads (see the uploads
[CONTEXT](../../context/uploads/.context/CONTEXT.md)), so a late PUT through the signed URL cannot
change receipted bytes and lifecycle expiry never touches sealed objects. Receipt only an awaiting
entry under its import row lock, using database time to reject stale keys. Replays never replace
received bytes. Oversize files are reported without uploading bytes.

Binary receipts inspect only the 64 KiB head (measuring image dimensions and checking whether a
preview is needed) and store the browser-computed SHA-256; full bytes are read back only for
tracked text files within `TRACKED_TEXT_LIMIT_BYTES` (to decode UTF-8/UTF-16,
extract frontmatter aliases, and hash) and images needing preview conversion. Keep
`changed_after_upload` separate from `changed_after_pick`: a re-pick matching the receipt clears
the first; it clears the second only if its size and time prove it was also the original pick.
A matching copy proves nothing about the pick. Both contribute to "needs a look".

## Conversion

A file that can't become a document remains a binary under its literal
name, with reason `kept_as_file`: `fileKindOf` would make its name a document (a
registered text extension, or none, which an upload reads as a text file) but its
bytes or size make it a stored file. HTML is a text file like any source file. For example, a document `binary` and a kept file `binary.md` both
resolve: look up literal paths before suffix aliases and use the row's
kind, not its suffix, when renaming, moving or copying. Embedded DOCX and EPUB images are separate file nodes under `.meridian/assets/`, not data URLs
and not wrapped in a sibling folder beside the document; originals live as
file nodes under `.meridian/originals/` linked from `document_originals` (one-to-one for `.docx`,
many-to-one for `.epub` chapters sharing one `.epub` original). An `.epub` unpacks into a folder
named after its OPF title (or filename stem) with TOC-ordered subfolders and Markdown chapters,
preserving TOC/spine sibling order rather than code-point order.
Derived row IDs cannot collide with selected files. If a late loss can't
be repaired, surface it on the DOCX or EPUB's "needs a look" status.

Freeze effective destination and top-level segments in the first plan so
restarts don't change the paths already in seeded text. Bind selected link
targets directly to their planned IDs; never fall back to registering those
as address-based ahead refs. Preserve distinct link occurrences even if
their text addresses match.

## Organize transaction seam

Organizer batches and reveal take the project key before locking the import
to check its lease, state and project liveness. The lease isn't a capability on
the upload path. Don't open a separate Context transaction. Seed snapshots
under the final IDs but don't give them document rows until reveal. Commit the
text and its generated link identities together; a resumed pass cannot
regenerate IDs already embedded in text.

Reveal submits the whole tree once, registers and settles links, and moves the import to
`finishing` in the same transaction while holding the lease. Names may become twins and replay can
restore a deleted destination rather than refusing. Keep planned twin suffixes aligned with
replay's arrival order. Post-reveal `finishing` runs idempotently outside the organize transaction
(projections, imported comments, `.docx` Flow comments and tracked-changes Work drafts) and
transitions to `finished` when complete; the organize queue retries `finishing` on failure.

## Commands and cleanup

Stop before reveal returns without waiting for storage I/O. The sweep releases
its objects and unreferenced first texts. Finish listing before deleting:
local and in-memory cursors are offsets. Active sweeps protect receipt and
converted keys. Terminal sweeps protect organized binaries because they now
belong to documents; after the final sweep, do not resweep without receipts.
Keep the headers after entry retention. Preserve typed conversion and Context
failures in diagnostics, not as additional browser entry reasons.
