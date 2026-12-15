# Upload intake

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [upload admission](../upload-intake.ts)
- [durable upload](../drizzle-upload-intake.ts)
- [upload identity](../upload-identity.ts)

`UploadIntake` owns both direct-to-storage uploads and placement. See the
[intake state machine](state-machines.md) and the [upload design][uploads].

- The signed PUT's type is never trusted: it is always `application/octet-stream`, and the type
  readers see is the one sniffed from the stored bytes, written when the incoming object is
  sealed into its final key. The seal must be conditional on the version that was inspected
  (`ifMatch`): the signed PUT can still replace the incoming object until then. The size must
  match the reservation. Stored bytes override filename and MIME hints when recognized. Decode
  text from those bytes, not the declaration; non-UTF-8/UTF-16 text stays a file rather than
  becoming empty text or replacement characters. Full-image decoding must succeed before a
  preview is kept. Keep the tracked-text size fence: even a few megabytes can make the editor
  unusable, and the byte cap does not bound the cost of binding each line. Chat uploads and
  imports share these rules through `ingestStoredObject` in `file-intake`.
- The intake ID binds the actor, owner, filename and size. New-chat attachments may reserve
  and finalize against a chat ID before its row exists; until that thread exists, the upload
  is private to `actor_user_id` with no chat ref and publishes its uploads hint to that user.
  Because any Space editor can reserve against an unused chat ID before Send, chat upload
  reads restrict an existing thread to its creator's uploads. The owner is a non-deleted
  primary chat, not a subagent. Attachments are flat, read-only, and never enter the tree
  or Trash.
- A source upload has no chat owner. The browser can put its stable document ID in a chip
  before the file lands; finish places it in `assets/` in the authorized source. Replay
  keeps both files when names repeat. The chip's label belongs to the writer once inserted,
  even if finish classifies the bytes differently. General ContextFS operations cannot
  create chat attachments.
- Undo or closing the Composer can stop a PUT, not a finish the server has received.
  A missing presence entry is not proof the upload was abandoned; peers check intake
  status and use the heartbeat window. The recovery window for Retry is longer.
- The sweep claims an abandoned row before deleting its bytes. Releasing bytes first could
  race a successful finish and leave the writer with a missing file. The sweep cannot
  collect objects left by a failed delete after finalize or a late PUT after the row is gone.
  An eventual project purge must release intake objects before cascading their rows.
- Concurrent finishes can overwrite the same final key after one has checked it. A
  writer retry sends the same bytes; changing this assumption would require an
  attempt-scoped object key.
- A `.docx` or `.epub` chat upload keeps the original file as its primary finalized binary row and,
  in the same finalize transaction, inserts deterministic finalized sibling rows (`<intakeId>:md`,
  `<intakeId>:comments` when `.docx` comments exist, and `<intakeId>:image:N` for extracted images)
  so retries are idempotent and reading the pill URI can resolve the converted Markdown and
  comments by intake ID without guessing filenames. Extracted images are persisted before
  `<stem>.md` so link binding resolves relative image paths inside the transaction. If conversion
  fails, the primary file still finalizes on its own.

[uploads]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/uploads.md
