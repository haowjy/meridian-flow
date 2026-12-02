# Handoff brief

A handoff creates a destination thread and pending system seed S. The independent
brief service owns generation, Stop, Retry, accounting, and release wake; a
brief is not a run or inbox item. Creation and HTTP contracts live in the
[threads domain](../../threads/.context/CONTEXT.md) and [handoff API](../../../../../../docs/api/thread-handoff.md).

## Claim and seed lifecycle

Handoff first performs an idempotent destination lookup. If absent, it holds
the destination `RunClaim` before creating the thread, S, and source event in
one transaction. The held claim has no lease. A competing holder creates
neither seed nor thread and returns `handoff_in_progress`. Retry uses the same claim. When a
reply is holding it and the latest seed can be retried, the route answers `handoff_retry_waiting`
so the client can keep the same id until it can append safely. A seed that is not retryable
returns `handoff_retry_unavailable`.

After commit the claim transfers to detached brief work. The brief keeps it
through its ending transaction; a destination wake cannot start while S is
pending. Release calls the shared `wakeIfRunnable`, which rereads the queue so
messages, controls, and Work notices run after S without a seed-specific gate.
A rollback or untransferred path releases the claim.

`brief-request.ts` prepares the source-shaped request through the selected turn
and invokes the shared [summarizer](summarizer.md) once, which picks the
summary path; preparation or summary failure is final and needs a new S to retry. S freezes source identity,
cutoff, typed summary telemetry, and the `handoff-brief` block. A writer
message at the cutoff is reported as open, not answered by the brief.

The destination, not the source, owns the brief's credit hold and debit.
Paid usage commits before S's ending transaction, which stores the priced
responses even if the worker lost its claim or S is no longer pending.
Stop or claim loss aborts a wait on credits. Stop settles
S as cancelled under the destination lock and aborts the local worker; it sends
no separate wake. Claim loss or shutdown leaves S pending so recovery can mark
it interrupted; only Stop settles cancelled. A launched brief after shutdown
also leaves S pending. The bounded tracker drains detached work before process
exit.

## Projection and lineage

The status reader projects pending S as `awake/generating` without a running
turn id; this is an indicator, not a lease. Orphan repair writes an unavailable
card, interrupted recovery metadata, and the history read line. A settled seed
appends `handoffSeedBlock`, whose source line says `continuesFromLine(sourceRef)`
and adds "Read the full conversation with `thread_history({ref})`" only when the
handoff's bake advertises `thread_history` (`historyReadableAt`); source history is
never copied. A spawn's child seed is the other shape: it appends
`threadReferenceBlock` (`thread-reference.ts`) unconditionally, with no bake gate.

A handoff starts a new `rootThreadId` while retaining `originTurnId`. Its No Work
Scratch starts empty; source lineage remains reachable through its first-chat
handle. Forks do not re-root, and credits/results use the new root.
