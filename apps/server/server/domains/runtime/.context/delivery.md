# Delivery

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [delivery boundary](../loop/delivery/delivery-service.ts)
- [run settlement](../loop/delivery/execution-settlement.ts)
- [turn admission](../admission/user-turn-admission.ts)
- [durable hand-back](../adapters/drizzle-hand-backs.ts)
- [materialized context](../loop/turn-context-assembly.ts)

The durable boundary between input and a run. See
[run preparation][preparation] and [controls](controls.md).

## Run identity

Write execution/turn membership once and bind the receipt with the
reservation. Retry carries its reserved writer messages through start-time
compaction to the first answer. A yield or cancelled/orphaned compaction
leaves those messages for the next execution. Start wakes after the enqueue
commits; the sweep recovers enqueues a dead process didn't wake.

## Run state

Derive RunState from rows, not wall-clock expiry. Mark every changed input
under the thread lock to journal one whole record in the same transaction.
Work notices aren't inputs. Distinguish the event cursor from the
head cursor: the latter includes every projected frame at that journal
sequence. A user-admission replay keeps its original version.

## Stop and hand-back

Validate adoption, binding and Stop under the same chat lock: a message
can be handed back or answered, never both. Match cancellation against the
execution ID regardless of lease expiry. Before dispatch use that execution's
own row; expiry-filtered liveness might miss a valid Stop. A Send now
answer confirms its action, not that any queued message was answered. Replay
the exact original body after a lost answer.

Replayed Stop returns the stored decision with a fresh RunState; it never reclassifies messages or cancels another execution.

A hand-back can target a provider-declined reply rather than queued IDs. Settlement stamps
`metadata.retractable = true` once on a failed assistant turn when the attempt is retractable
and has local writer messages; the client reads that flag instead of re-walking the chain.
Under the same chat lock, failed-attempt retraction runs its own planner
(`decideFailedAttemptRetraction`) behind the shared `handBackRequest` shell: when no run
lease is held, no writer message is pending, the target is the current failed attempt, and
the attempt drew nothing and called no tools, it takes back the whole writer receipt and
forgets the attempt together. A queued-ID hand-back never touches a delivered message. Only
the first request for the failed reply takes it back; replaying that request returns its
stored decision.

### Leaving the chat: the graph and the conversation

Identity lookups may traverse invisible turns; conversation readers must
apply hand-back and forgetting consistently, including page keys and counts.
A handed-back cutoff still has its position, but doesn't pin that turn in
compaction output. Restrict graph imports to callers that own this filtering.

### Forgetting a failed attempt

Prepare against the same forgetting decision that append commits, or the
request would use the wrong history. Forget only failed assistant or
compaction turns, never unanswered writer input. Failed-attempt hand-back
forgets the unforgotten attempt members under the thread lock by stamping
`forgottenByTurnId = latestTurnId`, emitting `turns.forgotten`, and recording
the failure end.

## Selection and admission

An open ask blocks inbox selection and prefix materialization. A writer
message resolves it atomically with enqueue; an already-waiting message also
prevents a pending ask from opening. A subagent report is never an answer.
A structured answer has no writer message: its wake row only hints that
a durable continuation is owed; claim the debt and acknowledge the hint
with the reservation.

Check submission replay/retirement under the same chat lock as message
and receipt insertion. Classify steer vs send there so a switch committed
from another tab governs it. Archived Work does not freeze its chats.

## Prepare and commit

Speculative preparation must not change durable history or live
continuation. Recheck leaf, selection, ask eligibility and the exact owned
receipt under the thread lock. Pair response, acknowledgement and release
with settlement. No-split adoption and yield don't create another assistant.
Setup failures before adoption don't immediately wake themselves into a loop.

## Materialized context

Adopt existing writer turns without a second append. Activated skills add
sibling system turns, not blocks on the writer's turn.

Enqueue a Work refresh in the mutation transaction for each affected
effective binding, including invisible threads. Creating or deleting a
Work targets none. A tool that updates, archives or unarchives its bound
Work skips its own thread because it already returned the new value;
a switch still refreshes its own thread. Idle delivery materializes
without starting a model call. Tools keep the Work and draft shown in
their request even if the writer or agent changes the binding mid-reply.

## References and images

Admit a mention only at the submitted canonical identity; a mismatch stays
plain text. A folder mention has no media or read effect. Actual document
reads happen outside the admission transaction; reuse frozen evidence on
replay. See the [media machine](state-machines.md#media-inclusion) for
chat-owned copies and link windows. Append decisions by turn, with removal
notices as their owners, so forks cannot inherit a decision without its
explanation.

[preparation]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/runtime.md#preparing-a-run-select-prepare-validate-commit
