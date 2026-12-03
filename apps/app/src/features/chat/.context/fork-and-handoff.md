# Fork and handoff

The contracts are the server's (`threads/domain/derive-conversation.ts`, the
transcript route's `inherited` range, the handoff seed codecs). Code lives in
`derivation/`.

## The actions

Hand off also sits under a writer message the model has, which is how a writer hands
off a source whose reply is still streaming. A queued, sending or failed message
offers none: a queued one is chained after the streaming turn, so the server's cutoff
rule would move it back silently.

The server normalizes the cutoff to the last settled turn at or before it. `ChatView`
provides a `TurnDerivation` only for a primary chat the server already has
(`canDeriveFrom`).

The composer picker saves the Agent, model and reasoning in a writable primary chat,
even before its first message. The reread preview runs only once the chat has a
complete turn and is not running. “Start new chat” is a separate handoff action,
offered only when the chat supports derivation, has a cutoff and the selected
Agent can be used. It cuts at the last complete turn that isn't queued. A writer
message counts, so during a reply the cut can be the message that reply answers.

Hand off under a turn opens the same picker in `turn` mode. It starts on the source’s
Agent, with focus in search. Agent rows choose a handoff candidate; only “Start new
chat” carries it out. Picked model and reasoning overrides go with the handoff as
`DerivationIntent.overrides`; otherwise the new chat uses its Agent’s own settings.
A fork of your own chat keeps its Agent and overrides. When you fork someone
else's shared chat, the app shows and sends General from your catalog, or the
first usable picker Agent if General isn't available there. The fork uses that
Agent's own settings. If the catalog has no selection to send, the server
resolves General.

## Navigate first

`startDerivation` mints the destination id, journals the intent in `sessionStorage`,
inserts an optimistic thread and opens it, and only then posts to the idempotent
create-or-get route.

- `optimisticForkPrefix` drops model responses, which the server's read lacks, so a
  reply's Info doesn't appear and then vanish.
- A message sent before the thread exists is held until creation settles
  (`whenDerived`). Submission recovery waits the same way, so a reload during creation
  doesn't look up or replay the message early.
- A reload during creation re-issues the journaled request with the same id before the
  chat reads its snapshot (`useDerivationResume`).
- A failure stays on the destination, as an alert row with Retry under the same id.

## The brief card

The brief is not an inbox command: it runs beside everything and holds the
destination the way a reply does, with no lease or phase. Each seed is a
`handoff-seed` row whose state is the seed's status. A failed seed's shell stays
neutral; `chatCards` supplies the failure and Retry. An older seed is superseded and
carries no failure copy or recovery action.

- **Retry** mints the new seed's id and appends a generating card at the leaf
  (`optimisticHandoffSeed` with the old seed's frozen source), then posts
  `POST /handoff/brief`. The stand-in sits after the turn it followed, so later turns
  render below it and a newer server seed stays the latest. A lost request keeps a
  failure fact on the original seed, not a stand-in.
- **A refused Retry** (409 `handoff_retry_unavailable`) wrote nothing. The stand-in
  goes and the snapshot refreshes.
- **A busy chat doesn't block pressing Retry.** The stand-in shows "Handoff brief queued" while
  the current reply runs. If the server reports `handoff_retry_waiting`, the stand-in keeps
  sending the same id after `Retry-After` while the chat is mounted. No second press is needed.
- **Stop** calls the turn cancel route with the seed's id (`useTurnStop`). A seed the
  server doesn't have yet offers no Stop.

After Stop, focus lands on Retry.

A seed freezes the source's title for display only, so a trashed source reads
"<title> (in the trash)". A message sent during the brief chains after the seed and is
answered once the brief releases the chat. The brief's start and end reach the chat as
a `meridian.thread.status` frame, which revalidates the snapshot.

## The inherited view

`useInheritedView` reads a fork's prefix from `GET /transcript?range=inherited` once;
the server clips the source at the cutoff, so later source turns never appear.
`buildTranscriptModel` puts the prefix ahead of the fork's own turns and marks those
rows `inherited`, never a synthetic anchor row.

- "From <source>" is one message with the link as a placeholder, so translations can
  move it.
- A failed read with nothing standing in shows an alert with Retry where the inherited
  rows would start, never a fork whose history silently vanished.
- Inherited rows never end the transcript or count as the latest reply, so a cutoff at
  a failed reply shows no failure line.
- Inherited replies render as their owner's and have no interrupt answers; inherited
  dividers are read-only.

## `from`

A spawned child's seed message is an inbox delivery, never a bubble, so its
`thread-reference` blocks get a `thread-reference` row. The parent's spawn card names
the same source from its own invocation-card props, so a reload's snapshot renders it
with no journal replay. The `meridian.agent.spawn` frame arrives before the card, so
nothing on the client reads it. `fromThreadRef` is a model handle and never renders.

`SourceChatLink` is the one door to a source chat. A primary in the project's chat list
is live; anything else asks the server with a one-row transcript read, which refuses a
trashed chat.
