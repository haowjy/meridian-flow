# domains/threads — thread persistence & event spine

Owns durable threads, turns, blocks, model responses, and the event journal that
feeds AG-UI clients. Threads use `thread_works` for Work membership: exactly one
primary membership is active, and No Work is a real Work row.

## Chat visibility

Chat lineages start private. A Space member can read their own lineage or one
shared with the Space. Only the creator can share it; either the creator or
the Space owner can unshare it. Sharing changes every chat in the lineage
together because they use the same Scratch, and in No Work, the same draft.
Only the creator can send turns, and they still need Space edit access.
Forking a shared chat always starts a private lineage, even for the creator.
A collaborator takes the settled transcript prefix into a chat under their
own account, with their own Agent binding and a fresh prompt bake. The fork uses
the collaborator's selection, or General if the request omits it. They do not
inherit the source chat's Scratch, pins, or editing targets. A source chat's journal does not announce
private derivations to Space members.

## Creation and derivation

Policy is in [fork and handoff][kb-derivation]. `SubagentThreadFactory` is the only
subagent creation boundary.

- An existing row answers a fork or handoff id as create-or-get only when owner,
  project, `originType` and `kind = primary` all match; any other row conflicts. The
  match never reads journal events.
- `threads.origin_turn_id` is `ON DELETE NO ACTION`: provenance is never nulled to let
  a source turn be deleted. Work purge keeps a deleted Work whose turns another Work's
  fork or handoff still inherits.
- The cutoff owner is the chat a fork's `origin_turn_id` points at
  (`findCutoffOwnerThreadId`), never the spawn parent. The chat the writer acted on is
  recorded beside it: as the handoff seed turn's `metadata.sourceThreadId`, and on a private
  source chat's `agent.fork` event.

## Prompt lifetime

Immutable bytes live in `prompt_bakes`; `threads.initial_prompt_bake_id` is
write-once, and `turns.prompt_bake_id` marks later epoch boundaries. Database triggers
reject bake updates and deletes except owner-thread cascades, and reject pointer
changes after the first non-null value. `findCutoffOwnerThreadId` is the only
cutoff-owner lookup; callers don't walk parent turns themselves. Advertised tools are
untyped `jsonb` here because the runtime owns their shape. The bake's Agent
identity belongs to that immutable row, not the selected Agent on the thread.
`baked_tool_access` records deferred definition hashes and connection grants
that cannot be inferred from the advertised array. A hidden `tool_updates`
turn replaces the held snapshot, not the bake. `heldSurfaceAt` starts at the
active bake and uses only updates on the effective path; an update tied to a
failed or stopped reply is not considered shown.
Assistant responses keep the requested picker model and effort, and the effort
resolved for their wire, so a pre-send preview can offer the setup that was
actually sent.

Raw provider causes stay in diagnostics, logs and `./mf`, while `turn.error` stores
writer copy. A failed reply's metadata carries `reason`, the gateway's `retryable`
verdict and `providerError` as debug evidence only: a non-retryable verdict renders as
a provider-declined block but never blocks a writer's explicit Retry, and provider
text never enters event logs.

## Durable state and event spine

- Snapshot `threadUsage` carries raw totals. `inputTokens` includes cache reads and
  writes, and only calls whose provider reported cache counters enter the hit-rate
  denominator.
- Work deletion marks live primary chats and descendants with `deletedByWorkId` in the
  same transaction; independently trashed chats are not marked, and a cascaded chat
  can't be restored until its Work is.
- Run liveness is read from the lease alone, and
  the snapshot's `liveState.runState` is the chat's whole `RunState` record
  ([run state](../../runtime/.context/delivery.md#run-state)).
- Writer-facing chat state (`{ state, reason, coldAt, toReview }`) comes from one
  server reader (`ChatStateReader` / `deriveChatState`), carried on thread list rows,
  the project chat feed, and thread snapshots. It reads any
  lease row regardless of `expires_at` so a stalled run stays `working` until recovery
  settles it.
- The thread snapshot builder reads rows, live state, watermark and journal head in
  one root repeatable-read view. `messageFate` reads a user turn's absence from that
  snapshot as a hand-back, so a snapshot that hides turns any other way has to expose
  `handedBackIds`.
- `ThreadEventHub` is process-local pub/sub and a bounded hot cache over the durable
  journal. Catchup installs a guard listener, replays, then merges buffered live events
  without gaps. Replay older than the cache seeks to the last projector reset strictly
  before the cursor's journal row, then projects the suffix: terminal rows reset the
  projector, and seeking into a reply without reconstructing it would change message
  ids and frame sub-indexes. Cold initialization captures a journal head, builds a
  private projector after the last reset at or before it, then publishes projector,
  cache and cursor together, so a failed bootstrap leaves no partial state. Client
  cursors are journal `seq` times 1000 (`EVENT_SEQ_FACTOR`) so one journal entry can
  project several AG-UI events; sequence gaps from rolled-back allocations are legal.
  Finished reply transport rows are pruned in the journal transaction after the next
  reply finishes; the newest finished reply remains available for reconstruction. A
  cursor below that retained boundary gets a replay gap so the client reloads its
  snapshot instead of silently losing stream frames. A hub that falls behind the
  retained boundary rebuilds and closes its subscribers' sockets, so they reconnect
  into that gap. Projected rows and `run_state.changed` rows are not part of this
  retention rule.
- Every custom event name the orchestrator projector emits needs an explicit client
  decision in `@meridian/thread-client`'s `src/turns/reduce-turn-event.ts` (apply,
  refetch or ignore); otherwise the app renders an opaque unknown component.
- Model tools route through the Work and draft shown in their request, paired
  with the chat's write mode (`threadExecutionContext`). Writer routes still read
  the live binding.

## Mutation lock order

A chat action that changes project state declares its project write key at the
transaction boundary, before any thread lock. This covers creating, spawning,
forking and handing off a chat, binding it to a Work, changing the Work's
default write mode, and registering a promoted result. Handle allocation requires
that key even when the thread repository is called directly. See
[thread lock order](../../runtime/.context/spawn.md#lineage-cancellation).

Plain Send, Stop, and question answers need only chat locks. Admission reads
the primary Work without locking its row: rebinding and Work deletion already
lock the chat, and archive does not block Send. Work mutations still lock their
participating Work rows; the project key comes first.

A writer or assistant turn commits before its Work and project activity stamps
are written. The stamp uses the Work that was primary when the turn was saved.
It runs in a separate keyed transaction and never delays the chat. A crash can
leave those lists sorted by older activity until another write stamps them;
the turn and the chat's own activity are already committed.

## Contracts

- `runTurnStartTransition` cross-instance losers receive a typed conflict mapped to
  HTTP 409. Don't map a generic unique violation to this result.
- A later turn never rewrites an earlier terminal status, so an old failed reply
  remains `error`; whether it is current is a render-time decision.
- The owner-aware trash command is the only soft-delete/restore boundary. Missing,
  foreign or concealed rows don't leak existence. A fully owned deleted thread gets the
  attested `thread_deleted` response; WebSocket subscribe still conceals it as
  `not_found`. Delete ends the chat's run, asks and subagent subtree inside
  the delete transaction, before taking the thread row lock (`stopThreads`, see
  [spawn](../../runtime/.context/spawn.md)).
- `rootThreadId` is non-null and authoritative. Organic primaries and handoffs root at
  themselves, as do forks of shared chats. Spawn and private forks copy the
  source root. A missing root is an integrity
  error, not a mapper fallback: one stale descendant breaks `thread_ls`
  (`listLineageChildren`), `thread_message` authorization, Work purge's dependent-root
  retention and trash restore's root-primary check, and the
  `(project_id, root_thread_id)` cascade FK would pull it into another conversation's
  deletion.
- Code that needs the latest turn reads `threads.active_leaf_turn_id`, never timestamp
  order: two turns created in the same millisecond are a normal production path.
- Visibility keys on `metadata.kind`, not `origin`
  ([why][kb-system-updates]). Keep the domain predicate, the SQL copies in `adapters/drizzle/transcript-reader.ts` and
  `turn-repository.ts`, and the view
  model's `classifyTurn` (`@meridian/thread-client`) in sync.
- `last_activity_at` and `conversational_leaf_turn_id` are written only by database
  projection triggers; no repository recomputes them. This departs from the database
  package's no-triggers rule, which protects columns with exactly one writer: this
  projection's risk is a future writer (a draft switch, a rebind) bypassing recompute, which
  only a trigger closes. A handed-back writer message or a forgotten turn never anchors
  the head or its preview; `AFTER UPDATE` triggers on `handed_back_by` and
  `forgotten_by_turn_id` recompute the chat.
- Readers apply a forgetting stamp only when the forgetting turn is inside the span
  they read (`inConversationSql(alias, throughPosition)`). The snapshot keeps forgotten
  turns, stamped `forgottenBy`, and the client hides them
  ([delivery](../../runtime/.context/delivery.md#forgetting-a-failed-attempt)).
- `block.updated` swaps a full custom block in place, never advances the active
  frontier or closes open segments, and rejects a missing block so a vanished card is
  not re-created. Orphan repair is the only path that settles a dead unsettled turn.

[kb-derivation]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/conversations.md
[kb-system-updates]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/request-prefix.md
