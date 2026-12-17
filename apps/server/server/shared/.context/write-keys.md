# Write keys

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [write ownership](../write-keys.ts)
- [key selection](../write-key-owners.ts)
- [transaction lifetime](../drizzle-transaction.ts)
- [confirmation inside writes](../edit-confirmation.ts)

Write keys serialize commits to a project or account, not authorization.
Declare all owner keys at the transaction boundary, before taking other locks.
Project creation takes account and new project keys; import admission also
uses the account key because the cap spans its projects. File grants, rooms,
tree lists and ahead refs all use the same owner keys.

A nested transaction shares its root's keys. Missing keys roll back the
root; only a command or an opted-in root retries, and each retry must
discover a new key. A separate root must never take keys under an open
root, even an unkeyed one: PostgreSQL cannot see the application's
parent-awaits-child edge, so it cannot break the resulting deadlock.
Flush rooms before entry and run follow-up writes after commit.

Plain Send, Stop and ordinary ask answers need only the chat locks.
Any action that also changes a Work or a chat's draft target takes the project
key before those
[chat locks](../../domains/runtime/.context/spawn.md#lineage-cancellation).
This includes `PUT /threads/:id/draft`, `work write_into`, lazy draft creation,
and Delete/Undo draft, so draft placement never races against draft deletion.

Press, Undo and purge declare the draft owner's key and all affected
Space-list keys, including Personal Space. Home configuration outside
Personal Space stays Live. A new ahead link to Home can add an account
key even when its holder is a project document. Recheck where the write
lands under the same keys. For a cross-list model move, prepare Copy
outside the transaction and commit it, its tree history and the model
receipt together under both keys.

Use `node --import tsx tools/qa/summarize-write-keys.ts logs/dev.log` to separate
wait and hold times, pool use, missing-key reruns and database lock failures.
