# Durable questions

This recipe checks a primary chat's `ask_user` call through its continuation.
Run it on an owned `MODEL_PROVIDER=mock pnpm dev` stack.

## Setup

Set `E` to the active work item's evidence directory. Create a project and chat
with `./mf`. Send a scripted reply whose only tool
call asks one question:

```json
{"name":"ask_user","arguments":{"questions":[{"question":"Which point of view should this scene use?","options":[{"label":"First person","description":"Keep the scene intimate.","recommended":true},{"label":"Third person","description":"Show more of the battlefield."}]}]}}
```

Use the JSON as the only mock tool call, then capture the open ask id:

```bash
./mf thread send "$chat" 'Choose the point of view.' --mock '[{"toolCalls":[{"name":"ask_user","args":{"questions":[{"question":"Which point of view should this scene use?","options":[{"label":"First person","description":"Keep the scene intimate.","recommended":true},{"label":"Third person","description":"Show more of the battlefield."}]}]}}}]' --json > "$E/ask.ndjson"
./mf thread view "$chat" --json --full > "$E/open.json"
ask=$(jq -r '.. | objects | select(.status? == "open") | .id' "$E/open.json" | head -1)
```

`./mf thread send` exits 6 with `outcome: "unproven"` while the answer is
missing. In `./mf thread view "$chat" --json --full`, the asking turn is
`awaiting_answer`, the ask is `open`, the chat is asleep and action-required,
and no tool-result block exists.

## Races and recovery

- Submit two different answers from independent tabs, then race answer vs an ordinary send. Exactly one resolution and at most one continuation. With a question paused at `ask.pending`, send a message before releasing it: resolve as replied without opening a card.
- Stop the asking run in that pause after it adopted a message above the pressing tab's watermark: Stop must not cancel it. Release and answer once.
- Crash at `ask.pending` (`HOOK_CRASH_AT=ask.pending HOOK_CRASH_ARM=<armed-file>`); restart and verify repair clears the uncommitted question. Repeat at `ask.answer.afterCommit`: the settled result remains and one continuation consumes the wake row. A plain restart with an already open question leaves it open.
- Script two `ask_user` calls in one tool batch (two questions plus one). One ask, two results with the original grouping, one continuation. A queued child report must wait until the ask is answered.
- In a page wrapper around `WebSocket.prototype.send`, drop only JSON frames of type `ask.answer`. Restore send after the failed answer card and retry: same submission ID, one continuation. Reload with locally typed words after another tab resolves the ask; the words return to the composer.
