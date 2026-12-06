# Runtime state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [run lease Quint model](../spec/run-lease.qnt) (`pnpm check:specs`, `pnpm spec:approve run-lease`)
- [run lease](../adapters/drizzle-run-claim.ts)
- [agent loop](../loop/execute-loop.ts)
- [swap preview](../loop/preview-thread-swap.ts)
- [finalizer](../loop/execution-finalizer.ts)
- [ask continuation](../asks/ask-service.ts)
- [turn admission](../admission/user-turn-admission.ts)
- [spawn status](../spawn/child-run-coordinator.ts)
- [wrap-up](../loop/compaction-phase.ts)
- [labels](../tools/document-text.ts)

A run is one stretch of the server working a chat; a turn is one history entry. See the [machine index](../../../../../../.context/state-machines/index.md).

## Turn status

```mermaid
stateDiagram-v2
  [*] --> pending: reserved reply, compaction turn, handoff seed
  [*] --> streaming: assistant turn written by the loop
  [*] --> complete: system row, including a swap prompt boundary
  pending --> streaming: the reserved reply starts generating
  pending --> complete: finalizer, success
  pending --> cancelled: finalizer, cancelled
  pending --> error: finalizer, failed
  streaming --> complete: finalizer, success
  streaming --> awaiting_answer: finalizer, asked
  streaming --> cancelled: finalizer, cancelled or thread unavailable
  streaming --> error: finalizer, failed
  awaiting_answer --> complete: ask answered
  awaiting_answer --> cancelled: ask cancelled
  complete --> [*]
  cancelled --> [*]
  error --> [*]
```

`awaiting_answer` is terminal for the run, not for the ask. Treating it as live would recover a turn waiting for the writer. Keep the ask and turn settlement together; an unavailable chat cancels instead of opening the ask. `pending` also covers compaction and handoff seed work. The finalizer records `external_session_ref` only on transitions into `complete` or `awaiting_answer`; `cancelled` and `error` leave it unset so a broken external session is never resumed.

## Run lease and phase

```mermaid
stateDiagram-v2
  [*] --> asleep
  asleep --> generating: startExecution inserts the lease
  state awake {
    generating --> waiting: tools dispatched
    waiting --> generating: next model call
    generating --> compacting: compaction starts
    compacting --> generating: next model call
  }
  awake --> asleep: lease released, or expired and settled by recovery
```

Cancellation is a flag, not a phase. Liveness reads can filter expired leases; the writer’s working state and owned settlement do not. Expiry is not proof a claimant is dead. Phase publication is best-effort and cannot gate work; `executeLoop` drives it through `@meridian-flow/runtime/loop`'s `RuntimeEventSink`.

## Agent loop step

One run's generate, settle and tool cycle inside `executeLoop` on `@meridian-flow/runtime/loop`'s `runAgentLoop` ([`execute-loop.ts`](../loop/execute-loop.ts)).

```mermaid
stateDiagram-v2
  [*] --> next_step: runAgentLoop starts
  next_step --> generating: nextStep builds request (generate)
  next_step --> stopped: cancelled, yielded, finished, or terminal control (stop)
  generating --> settling: invokeModel finishes or credits exhausted
  settling --> tools: finishReason is tool_use with calls (tools)
  settling --> next_step: end_turn or first context_overflow (retry)
  settling --> stopped: error, max_tokens, credits exhausted, cancelled, or second overflow (stop)
  tools --> next_step: tool batch finished (continue)
  tools --> suspended: ask_user ended batch (suspend)
  tools --> stopped: cancelled during batch (stop)
  generating --> next_step: optional manual compaction failed (drive recovers)
  generating --> stopped: LostRunError, abort, or unhandled error (drive)
  suspended --> [*]
  stopped --> [*]
```

- `runAgentLoop` owns only seam order; Flow state (boundary drains, compaction, overflow retry flag, `createReplyMutations`) stays in `executeLoop`'s closure.
- Both `end_turn` and a first `context_overflow` return `retry` so `nextStep` handles boundary drains, eager post-reply compaction, or turn close in one place. Skipping that boundary drops queued writer messages or skips warned compaction.
- `executeLoop`'s outer `drive()` loop re-enters `runAgentLoop` only when an optional manual compaction fails and `failCompactionSuccessor` recovers; `LostRunError`, cancellation, and every other failure end the run.

## Runner session

Whether the active branch since its last completed compaction can resume a runner session or must project canonical history into a fresh one. Turn commits in [`execution-finalizer.ts`](../loop/execution-finalizer.ts) and forks or forgotten edits in [`turn-repository.ts`](../../threads/adapters/drizzle/turn-repository.ts) move a branch between these states; `resolveRunnerStart` in `@meridian-flow/runtime/loop` reads them on demand (used by [`preview-thread-swap.ts`](../loop/preview-thread-swap.ts)).

```mermaid
stateDiagram-v2
  [*] --> fresh: new thread, or completed compaction boundary
  fresh --> loop_active: assistant turn ends on loop
  fresh --> external_resumable: external turn ends complete or awaiting_answer with external_session_ref
  fresh --> project_required: external turn ends error or cancelled (no ref)
  loop_active --> loop_active: next turn on loop (resume)
  loop_active --> project_required: target runner changes away from loop (runner_changed)
  external_resumable --> external_resumable: same external runner ends complete or awaiting_answer with new ref
  external_resumable --> project_required: runner changed (runner_changed)
  external_resumable --> project_required: fork or forgotten branch continues same sessionId (session_superseded)
  external_resumable --> project_required: ref missing, wrong harness, or throughTurnId mismatch (stale_session_ref)
  external_resumable --> project_required: turn ends error or cancelled (missing_session_ref)
  project_required --> loop_active: projected turn runs on loop
  project_required --> external_resumable: projected turn ends complete or awaiting_answer on external runner
  loop_active --> fresh: completed compaction
  external_resumable --> fresh: completed compaction
  project_required --> fresh: completed compaction
```

- Canonical turn rows are never rewritten on a swap. `resolveRunnerStart` ignores in-flight (`pending`, `streaming`) and forgotten turns, and scans only from the latest completed compaction onward.
- `turns.hasSessionBeyond(ref)` checks whether any other turn in the same `sessionId` was written after `throughTurnId` (or at the same timestamp on another thread). Without that check, resuming a forked or rewound branch would replay turns that do not belong to it.

## Model-call hold

An in-process hold shares the writer’s balance across paid calls without changing turn phase.

```mermaid
stateDiagram-v2
  [*] --> checking
  checking --> waiting: positive balance held by other calls
  waiting --> checking: a hold is released
  checking --> exhausted: committed balance spent
  checking --> held: add estimated charge
  checking --> ended: cancelled
  waiting --> ended: cancelled
  held --> ended: cancelled or ownership lost before dispatch
  held --> streaming: rechecked ownership and dispatched
  streaming --> settling: usage reported
  streaming --> ended: no usage to debit
  settling --> ended: debit confirmed or failed
  exhausted --> [*]
  ended --> [*]
```

Commit the debit before releasing the hold. Publication still requires the caller’s lease or claim. See [billing](../../billing/.context/CONTEXT.md).

## Ask

```mermaid
stateDiagram-v2
  [*] --> pending: the model asks (ask-service)
  pending --> open: the asking turn settles awaiting_answer
  pending --> answered: unadopted writer message at publication (replied)
  pending --> cancelled: the turn ends another way, or the thread is unavailable
  open --> answered: the writer answers, or sends a chat message (resolution `replied`)
  open --> cancelled: Stop or delete
  answered --> [*]
  cancelled --> [*]
```

Do not open a question before its turn settles. Pending batches can append questions; open questions cannot change shape. A writer message settles the question and owns the ordinary inbox wake. A structured answer instead records an owed continuation. Take ask-row locks before the chat so deletion and answer can settle the same race.

## User-turn admission

```mermaid
stateDiagram-v2
  [*] --> accepted: commit the writer turn and inbox entry
  [*] --> rejected: Work deleted or missing
  [*] --> retired: retire an unseen submission id
  accepted --> [*]
  rejected --> [*]
  retired --> [*]
```

Admission and retirement decide under the same chat lock. A rollback leaves no answer; a replay after commit returns the original one or conflicts if its fingerprint changed. See [a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).

## Media inclusion

Media decisions are append-only per block part. Putting a replacement decision on an earlier row would change a fork’s inherited prefix.

```mermaid
stateDiagram-v2
  [*] --> undecided: block stored
  undecided --> included: fits the model's media limits
  undecided --> excluded: over the model's image count or request size, or the file is gone
  included --> excluded: evicted for a new arrival, or the file is gone
  excluded --> included: a compaction re-admits it where the model's limits have room
```

Evict oldest inclusions in chunks to preserve prefix stability. Re-admission cannot evict. Model-specific unsupported media is a text fallback, not a durable exclusion. Resolve links after decisions; stable URL bytes outlive the cache window so a request near its end still works.

Media actually sent from writer attachments, mentions, and web results uses a chat-owned copy. Do not reevaluate it through the original file’s grant or substitute the original if the copy is missing. Uncopied document media is checked by identity and grant each request; unavailability is local to that file, while a storage failure is not a durable exclusion.

## Spawn status

Spawn outcome is not current chat liveness; see [child runs](spawn.md).

```mermaid
stateDiagram-v2
  [*] --> running: child thread created
  running --> succeeded: finalizer
  running --> failed: finalizer, or preparation or admission fails
  running --> cancelled: finalizer, after lineage cancellation
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
```

A failed report stays failed even if it captured partial output.

## Compaction wrap-up

Warn state comes from persisted history and whether the request is an in-run continuation, not a process flag.

```mermaid
stateDiagram-v2
  [*] --> ordinary
  ordinary --> ordinary: tokens >= warnThresholdTokens AND minimalTail >= autoTarget AND tokens < hardFitLimitTokens
  ordinary --> warned: tokens >= warnThresholdTokens AND canCompact AND hasAssistantReply AND requestWithMarker <= compactThresholdTokens
  ordinary --> compacting: tokens >= warnThresholdTokens AND canCompact AND (noAssistantReply OR requestWithMarker > compactThresholdTokens)
  ordinary --> compacting: tokens >= hardFitLimitTokens OR manual /compact OR provider context_overflow
  warned --> warned: in-run tool continuation AND tokens <= compactThresholdTokens
  warned --> compacting: in-run tool continuation AND tokens > compactThresholdTokens
  warned --> compacting: reply finishes (end_turn on a non-subagent chat; compacts eagerly while cache is hot)
  warned --> run_ended: ask_user, subagent completion, Stop, or crash
  run_ended --> compacting: next run starts (persisted marker present)
  compacting --> ordinary: summary succeeded (new prompt epoch)
  compacting --> failed: provider error / credits exhausted / provider context_overflow with nothing left to compact
```

Keep tools during wrap-up. Compact eagerly after a writer reply while its cache is warm, or before the next run after interruption. A failed compaction does not clear the marker. Retain enough room after compaction for another wrap-up; if the minimal tail cannot leave it, skip automatic compaction rather than looping.

## Document label snapshot

A response freezes paragraph labels before its first tool fires. Calls can update the next response’s labels, not their own selectors.

```mermaid
stateDiagram-v2
  state "No numbered snapshot" as unlabelled
  state "Numbered snapshot" as labelled
  [*] --> unlabelled
  unlabelled --> labelled: numbered read, edit result with current text, or first labelled grep
  labelled --> labelled: numbered read or edit result with current text replaces labels
  labelled --> labelled: grep keeps labels
  labelled --> labelled: changes view or other unlabelled result keeps labels
```

Changes reads compare against the latest recorded cut, even within this response, but do not replace it. The current room is a fallback only before any snapshot exists. History expiry may change merge planning, never the selector’s block identity. See [observation frontiers](document-text.md#observation-frontiers).
