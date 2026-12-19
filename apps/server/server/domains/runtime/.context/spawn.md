# Spawn and child runs

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [invocation](../spawn/resolve-child-invocation.ts)
- [child run ownership](../spawn/child-run-coordinator.ts)
- [cancellation](../spawn/lineage-cancellation.ts)
- [reports](../spawn/report-publisher.ts)
- [capabilities for one tool call](../spawn/spawn-capabilities.ts)

See [child conversations and reports][children] and [Stop][stop].
Parent activity on creation is part of creation; terminal and wake
activity is best-effort and can't gate a run.

## Invocation

A child never gains a grant its parent lacks (it takes the intersection of the
parent's and its own grants), and a name in the parent's retained roster always
spawns that pinned revision rather than a newer catalog winner. Any other name
spawns the Space's current saved winner, as a new chat would, with its own name
graph; `subagents` decides what the prompt lists, not what may start, and the
unnamed spawn is generic. Overrides select
from the caller's roster without mutating it, with the child's target winning a
duplicate name. Keep authored name resolution separate from whether the prompt
lists the name (`mode` only decides listing).

The child starts in the parent’s Work on the parent’s draft. Passing `draft`
accepts `"new"` for a fresh draft, a per-Work draft number (`2`, `#2`, `Draft 2`),
or a custom draft name that is unique in the Work. A missing, ambiguous, or
No Work reference never refuses the spawn: the child settles onto the parent's
draft (or auto-apply in No Work) and the spawn result reports what happened in
its warnings. The result names the draft the child started on. The child’s draft
does not change its Scratch owner.

## Messaging

Any of the writer's chats in the Space may be messaged in the background. Only
the caller's own subtree can be waited on: a foreground message to any other
chat is sent in the background and its result says so, never refused. From
MCP, `spawn` and `thread_message` are background only
([why](../../../lib/mcp-server/.context/CONTEXT.md#connected-app-chats-as-spawn-parents)).
A run admission refusal such as `credits_exhausted` is the spawn's error
result and the card's reason, in-app and from MCP alike.

## Lineage cancellation

A background child follows durable lineage, not a process session.
Cancel in the triggering transaction. Discover each subtree under its
parent lock so a child either commits first and joins the cancellation,
or sees its sender stopped. A spawn status belongs to the spawn run,
not the current activity of a re-tasked child.

**Wake fence.** Check the sender's owned uncancelled execution and the
receiver fence under the receiver lock, using database time for both. An
MCP call has no lease: its pending external turn is the sender's execution,
started at the turn's `created_at` (database time), and its chat's own wake
fence stops it, so Trash of an MCP chat refuses calls still in flight.
A stopped primary is not fenced from child reports. Keep target report
withdrawal separate from the wake fence: the stopped owner's own report
still needs to reach its parent after its lease ends. Post-commit local
abort is a speedup, not authority; a dying remote run can't wake others
over the durable fence.

**Chat lock order.** Take the project write key when mutating project or Work
state, then the chat advisory lock (`pg_advisory_xact_lock`, parents-first for
multi-thread), then the chat row (`FOR NO KEY UPDATE`), then ask rows
(`ORDER BY id FOR UPDATE`, no `SKIP LOCKED`) only when touched. Every runtime
ask reader-for-update and writer takes the chat advisory lock first, so
concurrent ask locks on the same chat cannot interleave. Work delete and purge
skip the chat advisory lock and lock only thread rows in parents-first order;
that exception stays deadlock-free because live asks are stopped under the
chat advisory lock before deletion locks, and deletion still locks thread rows
before any cascaded ask rows. A flagged run
closes its own pending ask; an answer that claimed the row first wins unless
its chat was deleted. Card reversal takes the same locks early.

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
