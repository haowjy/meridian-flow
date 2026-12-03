# domains/context/uploads — authoritative upload intake

`UploadIntake` owns upload identity from idempotency reservation through
finalization or deletion. Ownership and addressing are in the [upload
design][uploads].

## Contract

The browser sends the file to the store, not through the server. A chat attach and a file
dropped into a document (see Source uploads) share the routes' flow.

1. `start` takes name, exact size, type and `intakeId` (a UUID; a type that is not
   `type/subtype` becomes `application/octet-stream`). It refuses a name finish would
   refuse (`invalid_filename`, final: the client does not retry it), writes a `reserved` row (no
   name or file type yet) and returns `documentId`, `locationRevision` and a signed PUT
   to `incoming/<projectId>/<documentId>`. A size over `MAX_UPLOAD_BYTES` (100 MB, or
   100,000,000 bytes, in `packages/contracts`) is refused with `too_large`. Calling it again resumes by state:
   `reserved` re-signs (and counts as activity for the sweep), `object_stored` answers
   `stored` (finish, no PUT), `finalized` returns the result.
2. The browser PUTs the bytes (`uploadFileDirect`, `apps/app/src/client/api/direct-upload.ts`).
3. `finish` copies `incoming/…` to the object key first, then reads only the final key,
   because a repeated PUT through the URL can still change the incoming object. It checks
   the size against the declared one (`size_mismatch` deletes both objects and leaves the
   row `reserved`), reads the first 64 KiB, classifies from its first 8 KiB, and reads whole only text up to
   `TRACKED_TEXT_PERFORMANCE_FENCE_BYTES` (5 MiB: a document engine fence, since a 6 MB text did not open as a document and a 3 MB one took 15 s to create) and pictures that need a preview up to the
   preview cap (a JPEG, PNG or WebP only when the head shows it over 2048 px, or doesn't show its size).
   Classification and preview detection share the same byte sniffer. It can recognize a TIFF
   signature even when the image directory lies past the head. A type recognized from the stored
   bytes takes precedence over the declared type and filename and is saved as the file's MIME
   type, which the tree uses to display the file. Only unrecognized bytes use those hints.
   A signature identifies the format, not whether it can be drawn: the decoder must read the
   full image before a preview is stored. Text comes from the stored bytes alone: UTF-8, or
   UTF-16 with a byte-order mark. Bytes that decode as neither (GBK, Latin-1) stay a stored
   file through `keptAsFile`, whole. A
   tracked file with bytes but no text read from them is a failure, never an empty document. Then `claim` records the type
   (`reserved → object_stored`, guarded on `reserved`), then preview, the name, and one
   transaction of persist and `finalized`. Afterwards the incoming object goes, and a
   tracked document's final object too (its text lives in the document).

Nothing is compensated. A finish that fails after the claim leaves `object_stored` and
the checked object, and a retry reclassifies from it and resumes. A finish that finds no
incoming object answers `not_uploaded` and keeps the row. A source upload, once placed, belongs to its destination tree and follows that tree's
Trash rules. A chat attachment is read-only; it does not enter the tree or Trash.
Work purge releases its document and both storage keys.

`sweepAbandoned` (scheduler lane `upload-sweep`, hourly) drops `reserved` and `object_stored`
rows untouched for 24 hours, in batches of 50 until one comes back short, behind a partial index.
The row goes first and the objects only if that delete won: its condition is atomic against
`claim`, `finalize` and the `start` that touches the row, so a finish or start that lands after
the sweep listed the row keeps it and its objects. (Releasing the objects first once let a
finish complete between the two steps and lose its file.) A tab that closed after its PUT is
dropped the same way and its chip reads gone. A bucket lifecycle rule on `incoming/` should also
expire stray objects (late PUTs, crashes).

Known limits, accepted:
- A take-back (an undo, a delete, closing the Composer) aborts the browser's PUT and keeps it
  from calling finish, but a finish the server has already received cannot be called back: the
  file lands, and nothing in the text links to it. The client stops waiting; the server does not
  stop finishing.
- Two overlapping finishes can copy different bytes over the final key after the first read
  it, and a late PUT plus a slow finish can rewrite the final object of a `finalized` row. The
  signed length still holds and a project has one owner, so only the writer's own file is
  affected; the client's own retry sends the same bytes. The fix is an attempt-scoped copy key chosen at `claim`.
- A crash between the finish commit and the release of the incoming object, or a failed
  delete in `release` (it reports and does not throw), leaves an object no row names: up to
  5 MiB for tracked text, whose document holds the text, and the writer cannot see it. The
  sweep only lists unfinished rows, so a lifecycle rule on `uploads/` is no help either.

Text above 5 MiB is stored as a binary row that keeps its extension, so the model can't read it
(`Cannot read binary file as markdown`) and the writer isn't told. Nothing shows that yet.
The NUL check only applies to a declared `application/octet-stream`: Markdown declared as
`text/markdown` stays tracked with a NUL in it. Binding cost grows with line count, not bytes,
and runs on the event loop; the 5 MiB cap doesn't bound it.

The owner is a primary thread's id; a subagent resolves to its top primary. It
may be a thread id whose row does not exist yet (a New-chat attach), with no
foreign key. Unlike attachment intake, a lineage Scratch list cannot join until
its root chat exists. A deleted but retained chat can still
receive an upload: the intake keeps the attachment and reads hide it until the chat is restored.

The `(projectId, intakeId)` key binds the actor, chat, name and size, and the lifecycle
`reserved → object_stored → finalized`. Reservation allocates the stable document id, object
key and chat owner. Finish chooses the flat path under the project write key; the first name
keeps its path and a twin adds `~id`. The finalized intake and the document row commit
together. Collab seeds tracked text; binary content stays object-backed. The address uses the
chat's current handle, so an upload can finish before its chat has one. A same-key retry returns
the original result only when the actor, chat, name and size match the row.

## Source uploads

A file dropped into a document, or a picture, is a source upload: the same start and finish routes
as a chat attach, with any scheme but `uploads` (`POST /context/<scheme>/upload` and `/upload/finish`,
plus `workId` for a Work's Scratch). A chat lineage's Scratch refuses (403): only the model creates
there. It belongs to no chat: `owner_thread_id` is null, and the `source`
destination carries the scheme, authority and port the route resolved for the host. The client mints
the document id and sends it as the intake id (a UUID that no `documents` row holds, else
`idempotency_conflict`), so the link to the file stands in the document before the file exists, and
the door starts the upload before it inserts the chip.

Every upload keeps its own name where it lands: a chat's in its flat `uploads`, a source upload in
`<scheme>://assets/<name>`. The same file sent twice keeps both, each named `notes.zip`: the later is
a twin (rule 14), its path `notes.zip~b21c`. Finish binds and persists in the finalize transaction; `finalize` records the
path the file landed at (`UploadContentPort.persist` answers it), a twin's leaf with its `~id`.
`finish.failed` logs a fixed `reason`, never writer text.

`start` also answers `name`: the file's name, by the type guessed from the name and declared type.
The door labels a dropped file's chip with it. A guess that the bytes overrule (text past the text
cap kept as a file) can differ. The label is never rewritten after the file lands: a chip's words are the
writer's once it stands (see the link identity design). `assets/` is created by that write wherever it has gone missing. The chat-only
`lookupUpload` skips these rows.

`GET /api/projects/:projectId/context/uploads/:intakeId` (`UploadIntake.status`) reports a
project intake's state by its id: `uploading` (`reserved` or `object_stored` touched within 25 s
by `start`, `claim`, or `POST .../heartbeat`), `finalized` (with `documentId`), `expired` (open
intake with no heartbeat for >25 s, while the row itself still stays 24 h for Retry and sweep), or
`missing`. Peer picture slots poll this when presence is absent instead of inferring abandonment
from missing presence. A `doc:` ref on a file chip still resolves `gone` until finalized, and other
tabs' chips read "Uploading" from presence (`apps/app/src/core/uploads/upload-store.ts`).

A writer's undo mid-upload aborts the PUT and leaves the row `reserved` for the sweep; once
finalized, a source upload is an ordinary document in `assets/`; a chat attachment remains
in its read-only uploads mount. A name `start` refuses (`invalid_filename`) is final, on the client too
(`UploadRefusedError`); the name loop only renumbers on a collision, so it never changes a name
`start` accepted into one it would refuse.

A project has no delete path today (only soft delete), so nothing releases a project's objects.
`upload_intakes` rows cascade with their project; a project purge added later must release the
objects of its intakes first, as Work purge does.

Chat attachments are flat and cannot be created through general ContextFS operations.
Readers find only finalized attachments with a document row; nothing adds a source or
tree node for them.

[uploads]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/uploads.md
