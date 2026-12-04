# Inject chat failures without stopping the feed

Start with `./mf seed tools/mf/fixtures/chat-timing.json` on a mock stack.

Use the [queue fault injection](queue-controls.md) on a mock stack. For a failed reply, distinguish a 409 on `/retry` from a transport error; for a handoff brief, seed a retry with `delayMs: 60000` and drop its `/cancel` request. A lost response must not fork a second attempt.

Close a loaded chat's WebSocket with 4401. HTTP Send must still work and a reload must catch up. Compare with a recoverable disconnect (no card) and a refusal on one subscription while another chat remains live (only the refused chat gets a card).

Read `[data-failure-id]` and `[aria-live=assertive]`: one announcement per failure, empty after resolution, silent after reload. `./mf thread view` can confirm durable failures, not this tab's lost request.
