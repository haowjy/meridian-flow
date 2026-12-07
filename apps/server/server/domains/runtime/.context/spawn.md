# Spawn and child runs

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [invocation](../spawn/resolve-child-invocation.ts)
- [child run ownership](../spawn/child-run-coordinator.ts)
- [cancellation](../spawn/lineage-cancellation.ts)
- [reports](../spawn/report-publisher.ts)

See [child conversations and reports][children] and [Stop][stop].
Parent activity on creation is part of creation; terminal and wake
activity is best-effort and can't gate a run.

## Invocation

A child never gains a grant its parent lacks (it takes the intersection of the
parent's and its own grants), and a name in the parent's retained roster always
spawns that pinned revision rather than a newer catalog winner. Overrides select
from the caller's roster without mutating it, with the child's target winning a
duplicate name. Keep authored name resolution separate from whether the prompt
lists the name (`mode` only decides listing).

## Lineage cancellation

A background child follows durable lineage, not a process session.
Cancel in the triggering transaction. Discover each subtree under its
parent lock so a child either commits first and joins the cancellation,
or sees its sender stopped. A spawn status belongs to the spawn run,
not the current activity of a re-tasked child.

**Wake fence.** Check the sender's owned uncancelled execution and the
receiver fence under the receiver lock, using database time for both.
A stopped primary is not fenced from child reports. Keep target report
withdrawal separate from the wake fence: the stopped owner's own report
still needs to reach its parent after its lease ends. Post-commit local
abort is a speedup, not authority; a dying remote run can't wake others
over the durable fence.

**Chat lock order.** Lock live asks and owed continuations, then the chat
advisory lock, then its row. For a second chat, use parents-first order;
after the first chat lock, skip locked ask rows rather than waiting for an
answer transaction that may itself be waiting on a chat lock. A flagged
run closes its own pending ask; an answer that claimed the row first wins
unless its chat was deleted. Card reversal takes the same locks early.

Use parents-first `(spawn_depth, id)` for Stop, Work delete, restore
and purge. The project key stabilizes membership across spawn and rebind.
Plain ID order can deadlock against Stop. A Work root can have nonzero
spawn depth if its parent moved elsewhere.

Stop does not cancel background children (a foreground child follows the abort
signal); cancelling a turn cancels subtrees spawned by that execution; Trash and
Work delete cancel whole subtrees (Archive stops none); a child's terminal run
cancels its subtree before releasing its claim.

[children]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/conversations.md
[stop]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/composer-and-queue.md
