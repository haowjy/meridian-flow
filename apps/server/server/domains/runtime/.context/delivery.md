# Delivery

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [delivery boundary](../loop/delivery/delivery-service.ts)
- [run settlement](../loop/delivery/execution-settlement.ts)
- [turn admission](../admission/user-turn-admission.ts)
- [durable hand-back](../adapters/drizzle-hand-backs.ts)
- [materialized context](../loop/prompt/turn-context-assembly.ts)

The durable boundary between input and a run. See
[run preparation][preparation] and [controls](controls.md).

## Run identity

Write execution/turn membership once and bind the receipt with the
reservation. Retry carries its reserved writer messages through start-time
compaction to the first answer. A yield or cancelled/orphaned compaction
leaves those messages for the next execution. Start wakes after the enqueue
commits; the sweep recovers enqueues a dead process didn't wake.

## Who runs a chat

A chat is a **connected-app chat** when an outside connected app drives its turns over `/mcp`
(`isConnectedAppChat`, SQL `connectedAppChatSql`) and **Flow-run**
otherwise; a fork drops the connected-app metadata and is Flow-run. Every
incoming item lands in the chat's inbox whoever sent it; only the wake
differs. Every wake goes through the `InboxWaker`, which starts a Flow run
only on a Flow-run chat; on a connected-app chat it calls the `ClientWaker`, which rings the app
over MCP Events when it is subscribed
([MCP Events](../../../lib/mcp-server/.context/CONTEXT.md#mcp-events-waking-a-connected-app)). The wake sweep and the credit unblock skip
connected-app chats, and run preparation refuses one as "nothing pending", so a
Retry or any other start path never runs Flow's model on a connected-app chat. Add a
wake path through the waker, never a receiver check in a sender. A
connected-app chat's rows stay pending, not Working, until its client's next
tool call: `deliverToClient` drains them under the chat lock with the same
`drainInbox` a run uses, so they become the same turns as in-app, acks them
and consumes notices. It takes only the chat lock; a mutating call runs it
after `runExternalTurn` settles its turn. It leaves `control` rows
alone, since `drainInbox` acks its whole batch and nothing produces a control
on a connected-app chat. A connected-app chat can also send: its MCP call's
external turn is the parent turn for spawn and message
([Connected-app chats as spawn parents](../../../lib/mcp-server/.context/CONTEXT.md#connected-app-chats-as-spawn-parents)), and a child's report to it
waits in its inbox like any other item.

## Run claim

Every event for a chat lands in its inbox and every wake goes through `InboxWaker`.
The run claim is the atomic answer to "is someone already working on this chat?", so
overlapping wakes yield one run that drains everything: a wake that finds it held
returns, and the running reply picks up new items at its next step. Nobody waits on
it and nothing fails on it. It is a database session lock paired with an expiring
lease row because Flow can run more than one server process (deploy overlap, later
scale-out) and a crashed server must not hold a chat forever. Stop, the wake fence,
and the stale-run sweep read it. Connected-app chats never take it because Flow never
runs on them.

## Run state

Derive RunState from rows, not wall-clock expiry. Mark every changed input
under the thread lock to journal one whole record in the same transaction.
Distinguish the event cursor from the
head cursor: the latter includes every projected frame at that journal
sequence. A user-admission replay keeps its original version.

## Stop and hand-back

Validate adoption, binding and Stop under the same chat lock: a message
can be handed back or answered, never both. Match cancellation against the
execution ID regardless of lease expiry. Before dispatch use that execution's
own row; expiry-filtered liveness might miss a valid Stop. A Send now
answer confirms its action, not that any queued message was answered. Replay
the exact original body after a lost answer.

Replayed Stop or branch switch returns the stored decision with a fresh RunState; it never reclassifies messages, moves the active branch again, or cancels another execution. Switching branches while a reply is live cancels that reply, keeps its partial output on the departed branch, suspends any unanswered branch version, and hands back ordinary queued follow-ups. A plain queue hand-back leaves a sibling version alone (reporting it as answered) because a committed branch version is never retracted.

### Leaving the chat: the graph and the conversation

Identity lookups may traverse invisible turns; conversation readers must
apply hand-back and forgetting consistently, including page keys and counts.
A handed-back cutoff still has its position, but doesn't pin that turn in
compaction output. Restrict graph imports to callers that own this filtering.

### Forgetting a failed attempt

Prepare against the same forgetting decision that append commits, or the
request would use the wrong history. Forget only failed assistant or
compaction turns, never unanswered writer input.

## Selection and admission

An open ask blocks inbox selection and prefix materialization. A writer
message resolves it atomically with enqueue; an already-waiting message also
prevents a pending ask from opening. A subagent report is never an answer.
A structured answer has no writer message: its wake row only hints that
a durable continuation is owed; claim the debt and acknowledge the hint
with the reservation.

Check active-lineage ownership atomically under the
[chat lock order](spawn.md#lineage-cancellation) whenever background work
attaches to a chat, so an abandoned branch can neither leave an open question
blocking the active branch nor wake a reply on it: creating or extending a
pending ask requires an owned, uncancelled lease whose asking turn is still on
the active lineage (and finalization still settles any live ask even if its
turn is already terminal), and branch-bound child notifications are retired
whenever their caller leaves the active lineage.

Check submission replay/retirement under the same chat lock as message
and receipt insertion. Classify steer vs send there so a Work or write-target
change committed from another tab (compared against the active turn's pinned
`(workId, draftId)`) governs it. Archived Work does not freeze its chats.

## Prepare and commit

Speculative preparation must not change durable history or live
continuation. Recheck leaf, selection, ask eligibility and the exact owned
receipt under the thread lock. Pair response, acknowledgement and release
with settlement. No-split adoption and yield don't create another assistant.
Setup failures before adoption don't immediately wake themselves into a loop.

## Materialized context

Adopt existing writer turns without a second append. Activated skills add
sibling system turns, not blocks on the writer's turn.

Workspace changes (Work edits or rebinds, draft changes, write-target changes,
and attached Space changes) are not fanned out on mutation; request preparation
appends the workspace block whenever the active branch has not been shown one or
its fingerprint differs from the current workspace, so branch edits and linear
sends follow one rule without rebaking the prompt (see
[request assembly](request-assembly.md)). Tools keep the pinned `(workId, draftId)`
shown in their request even if the writer or agent changes the binding mid-reply.

## References and images

Admit a mention only at the submitted canonical identity; a mismatch stays
plain text. A folder mention has no media or read effect. Actual document
reads happen outside the admission transaction; reuse frozen evidence on
replay. See the [media machine](state-machines.md#media-inclusion) for
chat-owned copies and link windows. Append decisions by turn, with removal
notices as their owners, so forks cannot inherit a decision without its
explanation.

[preparation]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#preparing-a-run-select-prepare-validate-commit
