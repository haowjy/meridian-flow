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

A name in the parent's retained roster spawns that pinned revision, not a
new catalog winner. Any other name spawns the Space's current saved winner,
as a new chat would, with its own name graph; `mode` only decides
listing. `subagents` decides what the prompt lists, not what may start;
the spawn tool tells the model to prefer its listed Agents. The unnamed
spawn is generic. The child takes the intersection of the
parent's and its own grants. Overrides select from the caller's roster
without mutating it, with the child's target winning a duplicate name.
Keep authored name resolution separate from whether the prompt lists
the name.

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

| Trigger | Scope |
|---|---|
| Stop or Send now with thread reach | The owner's execution and asks, not background children. A foreground child follows the abort signal. |
| Cancel a turn | Subtrees spawned by that execution; a parked question is withdrawn. |
| Trash a chat or delete a Work | Affected runs, asks, owed continuations and whole subtrees. Archive stops none. |
| Child's terminal run | Its subtree before its claim is released. |

[children]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/conversations.md
[stop]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/composer-and-queue.md
