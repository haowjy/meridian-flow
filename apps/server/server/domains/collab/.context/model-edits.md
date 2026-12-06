# Model edits as commands

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [granted write](../domain/model-edit-write.ts)
- [command settlement](../adapters/drizzle-model-edits.ts)
- [room writes](../adapters/drizzle-agent-room.ts)
- [observation evidence](../adapters/drizzle-model-evidence.ts)

The call key is stable through retry and recovery. Store the tool outcome and receipts with
the room write, and publish the batch and caret only after commit. Never return success for
a write still waiting to save. A repeat returns the stored outcome.

- A call that cannot land because its prior target is gone returns a settled result, not
  an invalid request. A late edit to a closed owner can still land in its draft. If lifecycle
  changes the destination during preparation, roll back the claim and prepare in the new
  view before mutating. A stopped edit cancels while its owner is open; closing the owner
  can retain its already-arrived change.
- Recovery's `resolve` joins the finalizer transaction and can wait for an in-flight claim.
  Do not make the edit transaction acquire the finalizer's thread lock: that would make
  the wait circular. A cross-list move checks stored outcomes before staging binary copies;
  the command claim still settles concurrent attempts.
- A server failure is not the model's to retry. Restore the attempt's in-memory reply updates
  on rollback before retrying with the same command ID.

## Edits on Loro rooms

Plan against a private room copy taken under the document owner's key, on the same connection
as the append. Typing still merges immediately; the room's save waits for the key. Plan from a
usable observed frontier in that room; without one use the available current room or transcript
evidence. Never reject concurrent prose just because it changed. Use commit messages, not
text similarity, for who changed it. Model inverses credit the turn; card inverses credit the writer.
The command binds the ID used by both text and tree receipts.

## What the model was shown

An edit stores its evidence in the command, with the result block ID, even when a returned edit
only showed text. An error's evidence, like a read's, attaches only after the runtime stores the
result block. A timed-out handler never attaches late evidence. Observation frontiers are
room-specific; edits-only reads and inverses don't advance them. The reply tracks its own
committed inverse batches for later planning. Purging content or retiring a fork clears the
affected frontiers; Work purge clears evidence for chats it removes. Turn completion also prunes
strictly dominated document frontiers and duplicate `tree` snapshots within the thread.
