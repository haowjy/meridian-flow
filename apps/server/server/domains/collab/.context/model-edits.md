# Model edits as commands

Built in M10 part 2a ([design](https://github.com/haowjy/meridian-flow-docs/blob/main/work/local-first-design/document-commands/design.md)); the runtime's executor sets `ctx.modelEdit` for every `documentCommand` call (part 2b), so these are the production path. Nothing holds a write for a later save: the held machinery (response committer, thread-peer pool, response write lifecycle) is gone (part 2c).

A model's document-changing tool call (`edit`, `write`, `move`, `delete`, or `undo`) is one command, keyed by `modelEditIds(key)` (`shared/model-edit-ids.ts`: response id and tool-call id, so a retry and a recovering process derive the same id).

- `modelEdits().run` is `runCommand`: it opens the command transaction, claims the id as its first write, runs the effect in the part 1 savepoint and stores the tool result with the outcome. The effect throws `ModelEditRefusal` to answer without changing anything (an error result: `invalid_write`, `binary_file`, a path that never existed). An edit that cannot land because what it edits changed is not an error: it is a plain `done` row with `settled: [{ rule: "returned", why }]` (`document_removed`, `block_gone`, `purged`). An edit that lands with a closed
  owner (`work_archived`, `work_deleted`, `chat_frozen`) answers `returned` with
  `kept: true` and the normal write result. The tool starts by preparing for an open owner, which may read Copy sources
  outside the transaction. Under the project key it reads the actual owner lifecycle.
  If that changes the destination, the claim rolls back and the tool prepares in the
  new view before changing anything. A repeat of a settled key answers the stored outcome. `run` refuses an ambient transaction.
- A cross-list move looks up a stored outcome before it stages binary copies. The command claim still decides a race with another attempt.
- `modelEdits().resolve` is for a caller that stopped waiting: it inserts `never` with `ON CONFLICT DO NOTHING` (which waits on a transaction still holding the key), then reads the row. It joins an ambient transaction and opens none: runtime recovery calls it inside the finalizer's thread-lock transaction, where a connection of its own would wait on the lock the first holds. The edit's own transaction takes no thread lock, so waiting on its key cannot deadlock. The executor waits for an already-dispatched document command when cancellation comes from the run. A stopped run's edit still cancels under the project key if its owner is open; if deletion just closed it, the stored edit and its result survive the stopped turn. The tool's own deadline still applies.
- `modelEdits().write` is the one operation that reads, plans, lowers and appends under the document owner's write key. A writer's typing merges immediately; the room save takes the same key.
- A write at a draft destination (a grant that names a draft) reads and writes the draft's fork room of the document (`agentRoomFor`); a document only the draft holds is written in its Live room.
- A read inside a `run` effect (the text a returned edit shows) is the chat's own `agentEdit().read`: it joins the command's transaction and pulls nothing, as a write's room read does.
- A server failure (an apply or commit that failed, an effect that threw) is not the model's to retry: `effectSettler` (`lib/model-tools/document-tools.ts`) runs the effect once more under the same command id, and only a second failure is answered, as an edit that did not land and asks for no retry. What an effect leaves in memory outlives its rollback, so each attempt starts from a checkpoint of the reply's own updates (`ReplyMutations.checkpoint`) and a rolled-back one restores it; captured call inputs (a Copy's source nodes) stay immutable and each attempt derives its own.

## Edits on Loro rooms

A chat's `read`, `edit`, and whole-document `write` run agent-edit's Loro core over the server's `DocumentRooms` (`adapters/agent-edit-host.ts`). One core serves every chat, so the call's destination (its grant's, which the router passes as `WriteContext.linkView`: `linkViewOf` in `domain/agent-edit-router.ts`) picks the room: Live, or for a Draft chat its draft's fork room, from the first read, except a document only the draft holds, whose text is its own Live room (`adapters/drizzle-agent-room.ts`). The runner takes the write keys before the seam confirms the edit grants. A write's batch goes to `rooms.commit` in the command transaction, with origin `server:agent` and a commit message naming its turn (`commitMessage`, `by: {turn}`), and its receipt (`document_edits`, one part: the `delta`, the Loro `edit`, and `origin` naming the room it merged into and, for a Draft chat's write into a document only its draft holds, the draft) is written in the same transaction; the room imports the batch after the commit. The turn inverse (`adapters/drizzle-turn-inverse.ts`) takes each part back in the room it was written in, by design §2's Undo rule (`undoInRooms`), and commits each room's batch the same way (origin `server:inverse`; the model's own undo names its turn, so the next read credits it to the chat; the card's Undo names no one, the writer). Once the write commits, the host hands where it ended (`save`'s `caret`, agent-edit's `planCaret` / `settleCaret`, through the host's `wrote`) to its `AgentCarets` port, which shows the chat's caret there (`lib/agent-presence.ts`). The card's Undo and the model's own undo and revert work alike, whatever room the chat writes in now; what a Draft-mode turn did in its draft is the turn's restore instead, its card's `Undo` ([press](press.md)).

The Markdown engine's reads, writes and seeds (`domain/markdown-document.ts`), derivations (block text, word counts, links) and the effective reader's Markdown, numbered paragraphs and revision (`cutRevision`, `l1:`) read and write the same Loro rooms, a draft's fork included.

## One connection

The edit holds the document owner's write key while it plans, so a second connection or a process mutex waiting on a lock the first holds would never return, and Postgres would not see it. Every command shares this rule and its guard: a root transaction or read snapshot opened under `runInCommandTransaction` runs inside it, and in dev and test a second connection throws. What cannot join moved:

| Step | Where it went |
|---|---|
| Room read stepped outside the transaction | `DocumentRooms.read` inside it copies the stored rows |
| Ahead-ref registration | `register` uses the command’s connection. A new waiting link to an account file under `~/.mars/` or `~/.meridian/` can add the target account’s key on a command rerun. |
| `runInRootDrizzleReadSnapshot` in address resolution | joins the command transaction |
| The model undo's capture snapshot | the ledger-only selection chooses grants; the selection runs again on room copies under the owner keys, and the answer is that selection's ([reversal](reversal.md)) |

Receipts (`document_edits.command_id`) take the id from `bindEditsToCommand`, bound by `run`, so text and tree receipts of one command share it without each writer passing it.

## What the model was shown

`modelEvidence()` (`ModelEvidence`) keeps `observation_frontiers` and `thread_shown_links`; the runtime reaches it through its `DocumentEvidence` port, and its own transactions write none of it.

- An edit's effect returns its evidence, and `run` records it inside the command, under `modelEditIds(key).blockId` and the call's thread and turn. A returned edit records the evidence of the text it showed in the same row. An error result records none; what its answer showed rides back in memory like a read's, and the runtime hands it on once the block is stored. A crash after the commit or a timeout loses nothing.
- A read's evidence is handed over with `resultStored` after the runtime stores the block. Only a returned value is handed on, so a handler that outlived its timeout attaches nothing.
- `forgetThreads` deletes both tables' rows for the threads a Work purge removes; `project_id` cascades a deleted project.
- `forgetFrontiers` deletes the frontiers of rooms that end: every room of a document whose content is purged (`releaseDocumentContent`, scoped to the owning account's projects, since only their threads can have shown it, so the room-key match runs on the project index), and the room of a fork the retention pass deletes for being empty (`onForkDeleted`, by room key).
