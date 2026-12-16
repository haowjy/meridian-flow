# Thread persistence

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [thread persistence](../adapters/drizzle/thread-repository.ts)
- [transcript](../adapters/drizzle/transcript-reader.ts)
- [event order](../adapters/drizzle/event-writer.ts)
- [prompt lifetime](../adapters/drizzle/prompt-bake-repository.ts)
- [derivation](../domain/derive-conversation.ts)

Exactly one primary Work membership is active; No Work is a real Work.

## Chat visibility

Sharing covers the entire lineage because it shares Scratch. Each chat can
also share access to the No Work draft it names. Only the creator can send (Space edit access still applies) and a fork of
a shared chat is always private, keeping who pays, whose `~/` is accessed, and
whose MCP sign-ins run tied to one account ([Space Sharing][kb-sharing]). A
collaborator's fork takes only the settled prefix and a fresh bake (never the
source's Scratch, pins or edit targets), and private derivations are never
announced in a shared journal.

## Creation and derivation

See [fork and handoff][kb-derivation]. Create-or-get matches owner, project,
origin and primary kind, not journal events. Preserve `origin_turn_id`
through purge: deleting another Work's inherited source would break its
provenance. The cutoff owner comes from the origin turn, not the spawn
parent or necessarily the chat the writer acted on.

`rootThreadId` is authoritative: primary starts, handoffs and shared-chat
forks re-root; spawns and private forks copy the source root. Don't guess a
missing root. It governs lineage visibility, message grants, restoration
and purge, and the cascade FK could delete the chat with a different root.

Every chat names its own draft. Forks, Handoffs and subagents inherit the
source chat’s draft unless their creator chooses another.
For a Handoff that is the chat the writer acted on, not the cutoff owner. A
collaborator's fork of a shared chat gets a fresh draft in No Work and uses the
Work's default draft in a named Work. In No Work the fork leaves the source's
draft behind, just as it leaves Scratch and edit targets behind. The client picks the draft and sends it, so the
optimistic chat and the server agree from the first frame.

In No Work several chats can name one draft, and three separate rules
read them:

- **Audience** (`DraftAudience` in `shared/draft-owner.ts`): an account sees the
  draft when some chat naming it is shared with the Space or was created by that
  account, and writes it only as such a creator. Every check of who may see or
  write a No Work draft (grants, review routes, trash holds, wake hints, pending
  counts, tree connections) uses this rule, never only the label chat’s visibility, so
  sharing any chat on the draft shares its pending edits. Draft rooms are keyed
  by the draft, not the label. The `threads` trigger notifies both the old and
  new draft keys when a chat changes which draft it names. Do not publish
  lineage or draft changes from application writes. Nothing ensures every chat
  naming a draft has one creator; the rule doesn't rely on it.
- **Label** (`draftLabelSql`): the earliest live primary chat naming the draft,
  or the earliest naming chat if none qualifies. Trash and restore can change this label.
- **Liveness**: a No Work draft stays editable while any live chat names it.
  Scratch still follows the lineage. No Work chats cannot pick another No Work
  draft: changing the only namer would otherwise hide pending edits.

The draft stays writable until every chat naming it is in Trash.

## Prompt lifetime

Agent identity in a bake is immutable and may differ from the selected
Agent. The declared tool array can't reconstruct held access: deferred
definitions and connection grants are separate. Tool updates replace held
access, not the bake; failed and stopped replies don't carry announcements
forward. Setup sync compares the active branch's effective bake and later
update turns against current Work and write mode so switching branches stays in
sync without rebaking; older rows written before context hashes exist fall back
to Work and draft identity. Keep requested
and resolved model setup separate so previews can describe the request
actually sent.

## Durable state and event spine

- Don’t filter expired leases out of writer-facing chat state: a stalled
  run is still working until recovery settles it. A pending handoff can
  also look working without a lease. See [RunState](../../runtime/.context/delivery.md#run-state).
- Read snapshot rows, live state, watermark and head in one repeatable-read
  view. An absent user turn can mean hand-back to the client; if another
  filter hides it, include the hand-back identity explicitly.
- The journal is durable; local commit callbacks and PostgreSQL notifications
  only invalidate, never deliver payloads. Replay merges with buffered
  live events without gaps. It reconstructs projection from before a
  reset boundary to preserve message IDs and frame indexes; failed cold
  initialization must not publish partial state.
- Retention removes all journal rows before the previous finished reply,
  keeping that finish marker as the floor anchor and the latest reply as the
  catch-up window (durable state lives in `turns`, `turn_blocks`, and
  `model_responses`). A cursor below the retained floor reloads its snapshot;
  a hub that falls behind closes its clients into that replay-gap path, rather
  than silently dropping frames.
- Each new custom event needs a client decision (apply, refetch or ignore)
  in `@meridian/thread-client`. A custom block update replaces the full block
  without advancing or closing live segments; don't resurrect a missing block.
- Preserve raw totals: input includes cache reads and writes, and the hit-rate
  denominator only counts calls whose provider reported cache counters.

## Chat search

Every chat search box and `thread_search` run one query: the feed query in
[chat-feed-repository](../adapters/drizzle/chat-feed-repository.ts). A chat matches
when its title or a message the writer sees as one matches: the writer's own
(`user`/`writer`) or the AI's reply (`assistant`/`assistant`), not a system kind,
not forgotten, not handed back. Reasoning, tool calls, cards, inbox and helper chats
are left out. A fork's inherited turns live under its source chat, so search finds
the source for them; matches on a branch the writer edited away still count.

- Text is matched on stored columns (`turn_blocks.search_text`,
  `threads.search_title`) normalized once by `searchNormalizedSql`; its JavaScript
  twin is `normalizeSearchText` in [search-text](../domain/search-text.ts). Change
  both together. Query-time normalization costs about 40× a stored scan.
- The query walks the Space's chats newest first and stops at a page. Two things keep
  it a walk: membership is checked once, apart from `threads`, and the message
  `EXISTS` carries `OFFSET 0` so Postgres can't hash every match in the database.
- No text index. `pg_bigm`/`pg_trgm` GIN indexes were measured and left out: the
  planner drove mid-frequency words from them (5 ms to 0.5 s) and chose `pg_bigm` for
  English names. A rare or absent term costs about 2.7 ms per MB of the Space's
  chat text, warm. Document search (#1173) decides indexes for chats and documents
  together; the measurements are on that issue.
- `match` (turn, snippet, highlight ranges in UTF-16 units) explains a chat found by
  a message whose title doesn't match: the newest matching message, cut from the
  original text by `searchSnippet`, which `thread_history` also uses.

## Mutation lock order

Actions that also write project state declare the project key before any
[chat lock](../../runtime/.context/spawn.md#lineage-cancellation), including
direct handle allocation. Plain Send, Stop and ask answers need only chat
locks: rebind and delete already hold them, and archive doesn't block Send.
Activity stamps for Work and project use the Work that was primary at
turn commit. They run separately and never delay the chat.

## Conversation visibility

Transcript pages read chronologically within an epoch whichever way they page;
the live tail is outside the settled cursor chain.

Use the active leaf, not timestamps, for the latest turn. A later turn
doesn't rewrite an earlier terminal status; Retry may be available even
when a provider's debug verdict said non-retryable. Never feed raw
provider causes to the model or event logs.

Visibility keys on `metadata.kind`, not origin ([why][kb-system-updates]).
Keep the domain, SQL, database projections and client classifier in sync.
Database triggers are the sole writers of last activity and conversational
leaf so a new mutation cannot skip recomputation. Handed-back and forgotten
turns cannot anchor those projections. Forgetting is evaluated per active path:
a turn is forgotten only when it carries a non-null `forgottenBy` stamp and
either is self-forgotten, has its stamper on the path, or is followed on the
path by a same-thread closing turn. Snapshots project `forgottenBy` relative to
the active path and clear it for turns not forgotten on that path
([forgetting](../../runtime/.context/delivery.md#forgetting-a-failed-attempt)).

Only the owner-aware trash boundary can attest deletion to the owner;
WebSocket subscriptions still conceal it. A cascaded chat restores only
with its Work. Stop its run, asks and descendants in the delete transaction
under the [lineage lock order](../../runtime/.context/spawn.md#lineage-cancellation).

[kb-derivation]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/conversations.md
[kb-sharing]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/space-sharing.md#chats-are-private-until-shared
[kb-system-updates]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/request-prefix.md
