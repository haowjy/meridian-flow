# Rebind and replay a live chat

Start with `./mf seed tools/mf/fixtures/chat-timing.json` on a mock stack.

On a mock stack, send an initial text step with a `thread_ls` call (so the step is durable) and delay the second text by 50 s. Open another tab, reload, navigate away and back, and reconnect after going offline. In each case compare the settled screen with `./mf thread view --json` by turn ID, kind, occurrence and item order, not React keys. Each half appears once. Stop in the window: a MutationObserver on the transcript and `[data-composer-stop]` must see neither the second half nor a resurrected Stop.

Hold only the `PUT /api/threads/:id/draft` request and send after choosing Draft. Return an HTTP success with an unreadable body; restore the route and refocus. The client replays the same `chat_draft` command idempotently, and the reply uses the chosen draft.

Open two chats on one browser connection, go offline, then stream 750 unique ordered tokens (`seek0` through `seek749`, one per chunk) and one tool call into one chat via `./mf`. Reconnect across the 500-event replay boundary. All 750 tokens and the tool appear once in order; none land in the other chat.

For a cursorless socket subscription, hold the head read and replace/unsubscribe before releasing it. The old acknowledgement must not bind the replacement. Compare a cursorless subscription at head (no catch-up) with `lastSeq: "0"` (catch-up). Complete a write while the browser's subscribe is held; rebind must not hide the durable write.
