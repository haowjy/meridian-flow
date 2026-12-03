# Runtime state machines

The states a run moves through. A run is one stretch of the server working a thread
(a chat), and a turn is one entry in the thread; other product words are in the
[glossary](../../../../../../.context/glossary.md). Thread filing
(trash) is in [threads](../../threads/.context/state-machines.md); every machine in the
repository is indexed in [the root index](../../../../../../.context/state-machines/index.md).

## Turn status

The state of one turn row (`turns.status`). States and the terminal predicate are in
`packages/contracts/src/threads/status.ts`; the column and its check are in
`packages/database/src/schema/agent-threads.ts`.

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

- **One writer for the end.** `loop/execution-finalizer.ts` maps a terminal cause to a status
  (success → `complete`, asked → `awaiting_answer`, cancelled → `cancelled`, anything else →
  `error`) and returns without writing when the turn is already terminal. A later turn never
  rewrites an earlier one, so an old failed reply stays `error`.
- **`isTerminalTurnStatus` is true for `awaiting_answer`**, although the ask later moves the
  turn to `complete` or `cancelled` (`asks/ask-service.ts`). In that predicate "terminal"
  means no run is working the turn, not that its status is final. Liveness, recovery and "is
  a model call owed" all read it: treating `awaiting_answer` as live makes recovery try to
  resume a run that is waiting on the writer.
- **An ask on an unavailable thread becomes a cancel.** When the cause is "asked" but the thread
  is deleted, the finalizer settles the turn `cancelled` and cancels the ask instead
  of opening it.
- **`pending` covers three kinds of turn**: a reply reserved before the model generates; a
  compaction turn, `pending` while it summarizes older history (`loop/local-turn.ts`); and a
  handoff seed, `pending` while its brief is written. Waiting on a credit hold
  does not change turn status. A spent balance uses the existing failure path.

## Run lease and phase

Whether a thread has a live run, and what the run last said it was doing. The lease is a row in
`thread_run_leases`; `ThreadStatus` (`packages/contracts/src/threads/index.ts`) is derived from
it and stored nowhere else.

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

`cancelRequested` is a flag on the lease, set by Stop (`requestCancel`, `cancelExecution` in
`adapters/drizzle-run-claim.ts`) in any phase. It is not a phase: a cancelled lease is still
held until the run settles and releases it.

- **An expired lease reads as asleep.** A dead process never writes "stopped"; its lease runs
  out and [recovery](recovery.md) settles the execution before a new claim. Reading an expired
  lease as live starts no new run; ignoring a live one starts two.
- **Phase is for display.** `publishPhase` in `loop/execute-loop.ts` swallows its own failures,
  so nothing may depend on a phase write having landed.

## Model-call hold

One paid request, in memory. The writer is still in the same turn and phase
while a call waits. Billing serializes admission and release for each account;
the run or handoff claim can cancel the wait.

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

On success, billing commits the reported charge before releasing the hold. A failed
debit releases the hold and fails the call. Publication still requires the caller's
lease or claim. See [billing](../../billing/.context/CONTEXT.md).

## Ask

One set of questions from the model to the writer (`asks`). The lifecycle shape is `askLifecycleSchema`
in `packages/contracts/src/threads/asks.ts`.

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

- **`pending` is invisible to the writer.** The ask opens in the same transaction that settles
  its turn (`openPending` in the finalizer), so no one can answer an ask whose turn is still
  streaming.
- **A `pending` ask takes more questions.** Later `ask_user` calls in the same batch append to it
  (`extendPending`); once `open`, its questions are fixed.
- **Structured answers require `open`.** A replay with the same submission id returns
  the stored answer. An unadopted writer message resolves either live state and owns
  the ordinary inbox wake.
- **Resolving writes the tool result and the turn status together**; apart, the card and the
  turn disagree.
- **Lock order: ask rows, then the thread.** Delete takes the same order when it
  races a settlement.
- A structured answer also carries `continuation`: `pending` while the run that continues from the
  answer is owed, `done` once that turn exists, `cancelled` when it never will. An open ask has no
  deadline: nothing resolves it but the writer's answer, a writer message in the chat, or a cancel.

## User-turn admission

One writer submission being admitted exactly once (`user_turn_admissions.state`;
`admission/user-turn-admission.ts`, `admission/drizzle-admission-records.ts`).

```mermaid
stateDiagram-v2
  [*] --> accepted: commit the writer turn and inbox entry
  [*] --> rejected: Work deleted or missing
  [*] --> retired: retire an unseen submission id
  accepted --> [*]
  rejected --> [*]
  retired --> [*]
```

Admission and retirement check for an existing answer under the same thread row lock.
A repeated submission returns the stored answer; the same id with another
fingerprint is a conflict. A lookup sees `not-seen` until a decision commits.
After a rollback there is no record, so the same id can still be sent.

This is the server half of [a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).

## Media inclusion

Whether one piece of media is in the model request: a picture the writer attached, a file the
writer mentioned that its read showed as media, or a media part inside a tool result. The unit is
`(blockId, partIndex)`: a picture or a mentioned file is part 0 of its block, and a tool result's
media are the indexes of its `content` parts. `loop/media-context.ts` decides;
decisions are saved per unit in `thread_media_inclusions`, one row per deciding turn, never
updated.

```mermaid
stateDiagram-v2
  [*] --> undecided: block stored
  undecided --> included: fits the model's media limits
  undecided --> excluded: over the model's image count or request size, or the file is gone
  included --> excluded: evicted for a new arrival, or the file is gone
  excluded --> included: a compaction re-admits it where the model's limits have room
```

- **Only a decision moves a unit.** A unit with a saved decision keeps it on every later
  request. Included media own the cached prefix: a new arrival may evict them, a re-admission
  candidate never does.
- **Eviction is a chunk.** When a new arrival does not fit, the oldest included media go until
  half the model's image count and request size is free, so the next several arrivals fit without
  moving the cached prefix again. Each eviction writes a removal notice turn, and the notice turn owns the decisions it
  reports.
- **The model's media limits are model facts** (`mediaLimits` in `lib/gateway/model-data.json`,
  from each provider's docs). The runtime owns whether a set of media fits a model (`fitMedia`:
  per image size and pixel side, the many-image rule, image count, total image bytes, inline request
  size) and picks the original or the preview for each file; this module owns only which units to
  drop when the set doesn't fit. Inline media (a bytes-only wire) go as the preview where one
  exists, and are bounded by Flow's own `INLINE_MEDIA_BYTES` where the provider documents no
  request size. The request's text bytes come off the provider's request size.
- **A model that can't take the file is not a decision.** A file over the model's size limit, of a
  type it can't read, or too large in pixels for the request becomes a text description (name,
  type, size, and "Unsupported file.") for that request and stays out of the saved decisions, because switching models
  changes the answer.
- **Links come last.** Only included units get a signed link (or bytes, where the object store has
  no link), after every decision is made. A link is identical for every request in the thread's
  cache window; when the window rolls over the prefix changes once, and
  `loop/prefix-cache-state.ts` predicts that as one miss. A link stays valid for the window plus
  an hour, so a request built at the window's end still has working links through the gateway's
  retries and the provider's fetch.
- **A sent file belongs to its chat.** What a conversation was sent never changes under it. The
  host copies each file the chat is sent as media into the thread's own storage
  (`chat-media/<threadId>/…`, a picture with its preview), and the media part keeps the copy's key
  (`chatCopy`): a picture the writer attached at admission, and a file a mention's read shows as
  media (a PDF) when that read is made (`createReferenceReader`). Every later request reads that
  copy through the same resolver with no placement or grant check, so deleting or purging the
  file changes nothing the model sees and the bytes stay where they were in the prefix. The copy
  goes with the thread (the Work purge lists the prefix and deletes it after commit). There is one
  copy per chat and stored object (its key is the source key's hash), so a resend or a second
  mention writes the same key. Admission makes the copies before it reserves the submission. A
  source whose bytes are gone leaves the part without a copy, and the request finds it unavailable
  and tells the model; any other copy fault throws `MediaResolutionError`, which fails the send
  with nothing stored, or the turn, and both are sent again. Nothing reads the file in the copy's
  place. A store fault on read (anything but a missing object) fails the turn; it is
  never saved as the file being excluded. A document read by the model has no copy: it
  reads the file as it is now. Web tool-result media always has a chat copy, with the
  source URL for diagnostics; no request resolves it back to the source site.
- **Access is checked on every request** for those other kinds, by the host's resolver, on the
  file's identity and the read grant, so a moved or renamed file stays visible. A file the thread
  can no longer read, or whose stored object is gone, becomes a first-sight or `asset_unavailable`
  exclusion for that file alone, never a link and never a failed turn.
- **Order is chronological.** Eviction and a compaction's re-admission rank media by block, then by
  part within the block.

## Spawn status

What became of one subagent (a child thread a run starts), as its parent sees it
(`threads.spawn_status`). It is the
outcome of the spawn, not whether the child thread is running now: see [spawn](spawn.md).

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

`spawn/child-run-coordinator.ts` writes `running` and the early `failed`; the execution
finalizer writes the rest from the same terminal cause that settles the turn. A failed report
stays failed even when partial output was captured.

## Compaction wrap-up

How a chat moves between ordinary generation, the pre-compaction warn window (notes step),
and compaction (`loop/request-preparation.ts`, `loop/execute-loop.ts`, `loop/compaction/decision.ts`,
and `@meridian-flow/runtime/gateway`'s `resolveCompactionTrigger`). Warn state is derived from persisted history
(`hasUncompactedCompactionNotes` after the latest complete compaction) and whether the current
request is an in-run tool continuation; no in-memory continuation state machine exists.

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

- **Terms:** `autoTarget = warnThresholdTokens - wrapUpRoom` (where
  `wrapUpRoom = compactThresholdTokens - warnThresholdTokens`), `canCompact` means
  `minimalTail < autoTarget`, and `requestWithMarker` is the request estimate after appending
  the warn marker.
- **Warn eligibility:** At least one assistant response exists since the latest complete
  compaction, no warn marker exists since that compaction, `canCompact` holds, and
  `requestWithMarker <= compactThresholdTokens`.
- **Unrestricted tools and eager warm compaction:** All normal tools stay enabled during `warned`,
  and the hint tells the model to keep working normally while saving durable canon in the Space and
  working notes in `.meridian/scratch/`. On a writer chat, once a tool-free reply finishes
  (`end_turn`), the loop compacts immediately while the prompt cache is still hot (ending cleanly
  after compaction if no new writer message arrived, or continuing straight into any message
  that arrived meanwhile). Tool continuations past `compactThresholdTokens` compact mid-run and
  continue the task directly. If `ask_user`, subagent completion, Stop, or a crash ends the run
  first, the persisted marker triggers compaction at the start of the next run. If compaction
  later lands in `failed`, the marker stays persisted until a compaction succeeds. The warn
  marker itself is excluded from post-compaction retained tails (`isRetainableAfterCompaction`).
- **No repeated-compaction loop:** Automatic compaction plans optional tail retention and
  checks the minimal tail against `autoTarget`, leaving room for the summary and follow-up
  turns before `warnThresholdTokens`. If un-cuttable context (system prompt, pinned turns,
  and minimal tail) meets or exceeds `autoTarget`, automatic compaction is skipped and
  generation stays in `ordinary` up to `hardFitLimitTokens`.

## Document label snapshot

One snapshot per document in credited tool results. A model response freezes the snapshot
before its first tool runs. Finishing a read or edit can change what the next response
will use, but cannot change what the current one meant. The seen map advances separately
for each paragraph printed in full, even when a grep keeps the old labels.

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

Every paragraph number printed either comes from the snapshot or belongs to a cut
that will be recorded as the snapshot. A changes read uses the latest recorded snapshot,
including any read or numbered edit echo credited earlier in the same response. It marks
removed paragraphs `was N` if they were in that snapshot, leaves other paragraphs
unnumbered, and
does not replace the snapshot. Positional selectors still use the snapshot frozen for
the current response.

The edit echo prints its changed paragraphs and neighbors; its shift hint compares those
new labels to the snapshot frozen for the response. The current room is a fallback for
number resolution only when there is no snapshot. Once a number means a block id,
history expiry may change the planning cut but never the identity of its target.

See [observation frontiers](document-text.md#observation-frontiers).
