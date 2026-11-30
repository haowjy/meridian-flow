# Durable questions

This recipe checks a primary chat's `ask_user` call through its continuation.
Run it on an owned `MODEL_PROVIDER=mock pnpm dev` stack.

## Setup

Set `E` to the active work item's evidence directory. Create a project and chat
with `./mf`. Send a scripted reply whose only tool
call asks one question:

```json
{"name":"ask_user","arguments":{"questions":[{"question":"Which point of view should this scene use?","options":[{"label":"First person","description":"Keep the scene intimate."},{"label":"Third person","description":"Show more of the battlefield."}],"recommended":"First person"}]}}
```

Use the JSON as the only mock tool call, then capture the open ask id:

```bash
./mf thread send "$chat" 'Choose the point of view.' --mock '[{"toolCalls":[{"name":"ask_user","args":{"questions":[{"question":"Which point of view should this scene use?","options":[{"label":"First person","description":"Keep the scene intimate."},{"label":"Third person","description":"Show more of the battlefield."}],"recommended":"First person"}]}}}]' --json > "$E/ask.ndjson"
./mf thread view "$chat" --json --full > "$E/open.json"
ask=$(jq -r '.. | objects | select(.status? == "open") | .id' "$E/open.json" | head -1)
```

`./mf thread send` exits 6 with `outcome: "unproven"` while the answer is
missing. In `./mf thread view "$chat" --json --full`, the asking turn is
`awaiting_answer`, the ask is `open`, the chat is asleep and action-required,
and no tool-result block exists.

## Answers

From a fresh ask, run each command and script the continuation to report its
tool result:

```bash
./mf thread answer "$chat" --ask "$ask" --answer 'option:Third person'
./mf thread answer "$chat" --ask "$ask" --answer 'text:Alternate at the scene break'
./mf thread answer "$chat" --ask "$ask" --answer skip
```

Each answer completes the asking turn, leaves the tool use and result on that
turn, starts exactly one assistant continuation, and prints the resolved ask.
Replay the same `submissionId`; it returns the first resolution without another
continuation. Unknown options, blank text, too few answers and a stale answer
return `invalid_answer` or `ask_not_open` without changing the ask.

For three questions, answer an option, free text and skip in order. The view
lists all three while open and the result has three ordered entries with
`free_text` and `skipped` markers where applicable. A fourth question is
accepted; an over-limit request is rejected with `invalid_arguments`.

## No expiry, and two calls in one batch

An open ask never expires: leave one open past the old four minutes (`./mf thread view "$chat"
--json --full` keeps showing it `open` with no `deadlineAt`) and answer it later; it completes
once, with one continuation. Restart the stack with an ask open and answer it afterwards.

Script one reply whose batch holds two `ask_user` calls (two questions in the first, one in
the second). The view shows one open ask with three questions. Answer all three: the asking turn
carries two tool results, the first with two entries and the second with one, each echoing its
own questions, and one continuation starts. Open a new merged ask and stop it with
`./mf thread stop "$chat"` (or `POST /api/threads/:id/stop`); the browser hides Stop while
a question is open. Both calls end `{cancelled: true}` and no continuation starts.

## A writer message settles the ask

While an ask is open, send a writer message. The ask turns `answered` with resolution
`{kind:"replied"}`, the asking turn completes with one tool result per call
(`{answered:false, note:...}`), and one continuation's model request carries those results and
the message. Submit a message and an answer together, in both orders: one wins (the ask is
`replied` or `answers`), the other is queued behind the continuation or gets `ask_not_open`,
and one reply starts. Queue a write-mode change before sending: the message
and tool results reach the same model request in the new mode, with no
`ask_resolved` row. Pause at `ask.pending`, send a message, then release: the
ask settles as `replied` without opening. An already-adopted message or a
subagent report does not settle it.

## Queue barrier

A subagent's report delivered while an ask is open stays queued and is not adopted. Answer the
ask: one continuation adopts the ask result and the report, then produces one reply.

## Restart and crash windows

Use the crash controller with an armed file while starting an ask:

```bash
ARM=/tmp/ask-pending-arm; : > "$ARM"
HOOK_CRASH_AT=ask.pending HOOK_CRASH_ARM="$ARM" pnpm dev
```

After worker restart, stale repair cancels the uncommitted ask and the chat is
not action-required. For the committed-answer window, arm
`HOOK_CRASH_AT=ask.answer.afterCommit`, answer the open ask, restart, and inspect
`./mf thread view "$chat" --json --full`: the ask and tool result are resolved,
one `ask_resolved` row is consumed, and one continuation exists.

Restart with an ask open, answer it, and expect one continuation. A restart
while open leaves the ask open and the answer still completes once.

## Two claimants and lineage

Submit different answers from two tabs. One wins; the other receives
`ask_not_open` with the winning resolution. Repeat with turn-cancel
races; only one terminal ask and at most one continuation remain.

Forking or handing off an `awaiting_answer` turn returns “Answer or skip the
question first.” Regenerating the asking turn, editing an earlier message or
branching before it cancels the abandoned ask without a tool result. Stop and
thread deletion cancel the ask and its asking turn, record a withdrawn receipt
and start no continuation. Archiving the Work leaves the ask open.

Stop a running execution that has adopted a later message but is paused at a
pending ask. The Stop request must leave `cancelledExecutionId: null` and the
ask pending; release the pause and answer once.

## Browser confirmation

At desktop and 390px phone widths, confirm these checks:

1. Three questions show “1 of 3”, move through option, free
   text and Skip, preserve earlier answers with Back, and enable Send answers
   only when every question is answered.
2. The ordinary composer remains usable, with no Stop button. Send there and
   expect the question card to close and the receipt to read “Replied in chat”.
3. Reloading the page restores held answers from the tab's session storage; typed
   words of an ask that ended elsewhere return to the composer. A new question has no
   stale focus ring.
4. Drop `ask.answer` frames with a page wrapper:

   ```js
   const send0 = WebSocket.prototype.send;
   WebSocket.prototype.send = function (raw) {
     const frame = JSON.parse(raw);
     if (frame.type === "ask.answer") return;
     return send0.call(this, raw);
   };
   ```

   The device shows its answers immediately, then “Couldn't send your answer.”
   with Retry. Restore `send0`; Retry uses the same `submissionId` and continues
   once.
5. The receipt reports answered and skipped entries and expands to each
   question. Reloading is silent; resolution from another tab converges.
6. A one-question ask has no “1 of 1”, Back or Next. Option, Skip or Enter
   answers immediately, and prior composer words return afterward.

## Subagents and Stop

A child cannot call `ask_user`; it reports what is missing and its parent
continues. Spawn a background child and inspect its request: tools include
`return_result` and not `ask_user`.

Have a child report, let the parent message it with missing detail, and confirm
the child reports again. If the parent asks the writer, answer it and confirm
the child continues. Stop the child while the parent is deciding: the message
result is `thread_stopped`, the child starts no turn, and the queued re-task
remains queued. Stop a child with queued messages: its run is `cancelled`, its
inbox rows are acknowledged without a turn, `spawn_status` is `cancelled`, and
the wake fence prevents a later turn.
