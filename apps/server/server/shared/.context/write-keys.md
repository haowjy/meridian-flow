# Write keys

A write key serializes commits to one project's state or one account's own
files. It is a Postgres transaction advisory lock, not an authorization check.
The project key replaces separate locks for project lifecycle, Work creation,
and chat upload intake. Project creation and bootstrap take both the account
and new project's keys. Import create takes both keys for the account-wide
cap; the unique import ID resolves cross-account conflicts. Agent Save and
MCP naming take the folder or connection owner's key. Two other locks went
away without a replacement: the unused entry creation lock and the settings
lock, whose upsert already merges concurrent edits. The owner key also covers
room commits, tree-list updates, ahead refs and block certification. Works,
drafts and lineage lifecycle are read under the project key.

Pass the transaction's label and owner IDs to [the transaction runner](../drizzle-transaction.ts).
It queues in the process before opening a connection, then takes the whole
set in one ordered statement before the body runs. The process queue is
released on commit or rollback, before callbacks. The DB suite passed with the process queue disabled during the write-key
experiment; Postgres holds the lock even across processes.

A nested call or savepoint shares its root's keys. When a nested call needs
keys the root did not declare, the root rolls back. A command or a root that sets `retryMissingWriteKeys`
reruns with the enlarged set. A rerun requires at least one newly discovered
key; a miss that adds none reaches the caller as `WriteKeysMissing`.
Other roots report the first miss. Rollback callbacks run before the retry
decision, and their failures do not stop a command from retrying a deadlock
or rerunning with the missing keys.

A separate root cannot take write keys while any root in its call chain is
open, even an unkeyed one: another transaction could hold the child's key
while waiting for a lock the parent holds. Postgres can't see that the
parent is waiting for its child. Flush rooms before entering the transaction
and do follow-up writes after commit. Room timers run independently of the
transactions that scheduled them.

A plain chat send, Stop, or ordinary ask answer does not take a project key.
Admission and retirement serialize on the thread row; the accepted admission
and the writer's turn and inbox entry commit under that lock.
A chat action that also writes a Work, including an allow answer that runs a
stored Work mutation, takes the project key before it locks the chat. Project writes have no other lock order; chat locks
keep their [local order](../../domains/runtime/.context/spawn.md#lineage-cancellation). The
answer and the action still commit together. Withdrawing a control takes the
project key before it reads the control: a concurrent enqueue may have just
admitted a write-mode switch that needs to update the Work.
A press or purge adds the account key if it finds home-file changes. The
tree-list store requires the project keys of the kept drafts an account-list
write names, even when their rows do not change. Draft purge can therefore
look for pending records under the project key alone. A fork save for a home file takes both keys because it can
change account-file retention and must serialize with Live compaction.

ContextFS declares the destination's owner before it provisions a source or
creates a document. A draft write to the account's files also takes the
draft's project key. Room commits and seeds join their caller's transaction;
the Markdown adapter can still open a keyed transaction for a standalone
write. Work write sets check the held keys against the Work, draft, and lineage
root rows. Thread mutations check the thread row in the same way. Turn inverses
run in a command transaction with the chat's project key. If a room needs an
additional key, the command retries with it. A new waiting link to a home
path can add the account key even when its holder is a project document.
The registry checks all target owners before registering a batch. ContextFS
writes, upload finalize, import reveal and room saves also opt into missing-key reruns.
A model move across lists prepares Copy outside the transaction and takes both
list keys in its model command. The Copy, its tree history and the model
receipt commit together.

Extract the measurements with
`pnpm exec bun tools/qa/summarize-write-keys.ts logs/dev.log`. The table
separates keyed and unkeyed attempts and reports wait and hold percentiles,
pool use, missing-key reruns, and Postgres deadlock and serialization errors.
