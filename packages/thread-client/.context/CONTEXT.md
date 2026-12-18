# Shared thread client contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [socket lifetime](../src/socket/socket-lifecycle.ts)
- [subscription catch-up](../src/socket/ws-thread-subscription.ts)
- [Stop and hand-back](../src/hand-back/operation.ts)
- [run projection](../src/run-state/run-state-view.ts)
- [message references](../src/message/occurrences.ts)

## Transcript view model

- The transcript is not a log. A Retry replaces the failure it names, even in
  a chain of retries. An older failure with no items or deliveries is hidden
  unless a card anchors it. Don't reapply forgotten stamps to inherited rows:
  the server already applied them at the fork boundary.
- Take identity from the input's provenance, not from an ID pattern. An
  optimistic row is not a stored turn. An Ask-blocked message stays queued
  until the continuation actually adopts it; a local answer attempt cannot
  change that classification.
- Pair tools across the whole turn before forming folds. A cold snapshot can
  have model text between a call and its result. Don't show a call again
  alongside its card. A result held before compaction is neutral; it proves
  neither a successful receipt nor a child report.
- Keep text localization in the app. Hosts without the command owner cannot
  reconstruct local failure cards from a snapshot.

## Message documents

Preserve authored whitespace and every chip occurrence; deduplicate submitted
identities, not rendered occurrences. A document upload's metadata takes
precedence. Hand-back restores literal Markdown so resending yields the same
blocks. Failed Send Edit, hand-back, and message Edit use the same composer document builder.
Return a link instead of guessing a document chip's owner or authority.

## Turn reduction

- One reducer per store with an injected clock. For a new CUSTOM name decide
  whether it applies, requires a read, or is intentionally ignored.
- The delivery cursor advances only on frames. Keep optimistic turns separate
  from authoritative server turns and project them over the server transcript
  rather than mutating it: a snapshot arriving mid-edit must not splice a stale
  cut tail back onto the branch, and a rejected edit must stop truncating
  without losing the server turns behind it. A snapshot preserves optimistic
  rows and a running turn but is authoritative on terminal state. Admission
  advances the floor even when its local row is gone.
- Apply a read before subscribing. Initially it must meet the admission floor
  and advance past the delivery cursor. When remounting a thread that already
  holds loaded history in memory (`runState.history !== null`) alongside a
  non-invalidated cached read, resume the subscription directly from
  `max(deliveryCursor, resumeAfterSeq)` without re-downloading a snapshot.
  A replay gap ends that join: keep the gap's bound with the transcript until
  a read covers it, even if the chat closes before the repair. Use the covering
  read's resume position to join again, not the skipped transport position.
  Other subsequent reads must not move the handler. Flush buffered text before
  merging the read with its record.
- A turn's end-of-stream check compares status and own text with the first
  covering read. A turn seeded or rewritten by a read cannot later pass as
  independent stream evidence, even if replay opens and ends it again.
- Tombstones, held dividers, and forgotten stamps are covered only by a snapshot
  with a `nextSeq` past their frame. `forgottenBy` is path-relative: a covering
  snapshot is authoritative and may clear a stamp when switching branches. Don't
  guess a divider's anchor: hold it and request a read when the stream did not
  carry its writer turn.
- On `meridian.thread.branched`, trim turns after `branchParentTurnId` (keeping
  optimistic edits anchored there) and request a fresh snapshot when `seq` is
  newer than the last applied snapshot. Fence turn-scoped stream frames and
  local-only running turns against the active branch so a dying run on an
  abandoned branch never revives rows on the active branch.

## Run state

Replace whole records by version. Retire intent only when the held record
covers its answer version. Keep answers for the view's lifetime so an early
answer or a journal rebuild cannot revive intent. A switch is not a message.
Decide message fate from one applied read, not a synced value assembled from
different frames.

Busy and queued depend on who answers the chat (`ChatRunner`, from the thread's metadata), not
on the record alone. Flow never runs a reply on a connected-app chat, so the server reports its
writer items as `awaiting_run` forever. The fold reads every one of them as waiting for the app
(queued, with the queue's × and Cancel queue) and never as busy, matching the server's
`hasQueuedWork`. Without the runner, a message waiting hours for Claude.ai would show the chat
as working. Send now needs an execution, so it never applies there.

A connected app's tool call is a stored `pending` turn, never a run: the server projects it as
`meridian.turn.created` plus its blocks as `meridian.block.upserted`, not `RUN_STARTED`, so the
browser holds it as storage does. Stop, Send now and the stale-reply prune key on a `streaming`
assistant turn, which only a Flow reply has. Projected as a run, the call showed Stop, which
handed back the writer's waiting messages, stopped nothing, and pruned the call's turn.

## Hand-back operation

Validate before changing command or transcript state. Only a complete,
contract-valid 2xx is confirmed; a definite 400, 404 or 409 is refused.
Anything else may have happened. Accept the receipt and retire the command in
one write, so an unwritten receipt remains recoverable by exact replay.
A Send now response lacking a cancelled execution ID only says this attempt
requested no cancellation.

## Command occurrences

A wire request and a visible attempt are different identities. Retry keeps the
former and allocates a fresh occurrence before save. Save them together, and
never send an unsaved occurrence. Hand-back resume keeps the last occurrence;
the Send journal re-drives a new one. An in-flight attempt doesn't replace a
failure already shown.

## Thread wire protocol and recovery

See the [state machines](state-machines.md). A cursorless request starts at the
server's current head; explicit zero requests history. A cursorless handler
joining a current lease gets no synthetic acknowledgement, so load its durable
projection on mount. Journal resume position in a read is not a socket
delivery acknowledgement.

A superseded batch can still reach already-live handlers but never settles
the current request. Correlated failure voids the lease: the client cannot
tell whether the server replaced the old one before reporting it.
A gap advances to the server's floor and installs a replacement request
before notifying the handler, so removal in that callback can cancel it.
Reconnect clears pending replay, not delivery positions.

## Thread socket deadlines

Keep separate deadlines for handshake, socket silence and per-thread replay.
Non-ready frames cannot extend handshake and socket pings cannot extend replay.
Retire an expired socket before requesting native close. A replay deadline
doesn't drop the connection. The replay budget covers slow cold journal paging
and concurrent historical replays; don't size it from a warm reply.
A CLI command deadline caps what the CLI waits for, not how a socket detects
failure. Shortening the silence timer to a command timeout would kill quiet
healthy connections between pings.

## Socket observation

Observe closes before fencing stale socket generations so intentional closes
remain visible. Fence all product callbacks and reconnect decisions. Keep URL
and raw close reason out of diagnostics.

## Client failure delivery

Diagnostics are not a failure store. The owner logs and retires occurrences;
the batch adapter only transports and deduplicates. A terminal socket failure
shares a single occurrence across threads; a refused subscription owns its
own. Retryable errors aren't failure cards.

## Asks

Reads, stream frames and answers share monotonic ask settlement. The asking
run can end awaiting an answer; a later ask resolution ends that turn without
another run frame. Retry the same answer with the same ID. If the server says
the ask is closed but the winner isn't known, read to settle it rather than
submit again.
