# Queue timing and lost responses

Start with `./mf seed tools/mf/fixtures/chat-timing.json` on a mock stack.

Use an owned mock stack. Complete one reply before testing queued compact. Hold the next reply with `delayMs: 30000` and queue messages from two independently named browser sessions.

Inject faults with a one-shot `window.fetch` wrapper matching only the target chat's POST; leave WebSocket traffic alone. To lose the response after commit, await the original fetch then throw `TypeError('Failed to fetch')`. To hold before dispatch, await a promise resolved by a second eval before calling the original fetch. Restore fetch before Retry.

- Lose the `hand-back` response after the server commits Cancel queue, then reload only the pressing tab. Replay must restore the queued words once in its composer, never in the other tab. Fill `sessionStorage` to `QuotaExceededError` to test a failed local recovery write.
- Hold `send-now`, press Stop, then release Send now. Stop's hand-back wins; the stale action must not cancel the next reply.
- Hold `hand-back` until a delayed mock `thread_ls` boundary adopts the queued message (`./mf thread view` no longer shows it queued). Release; the message stays in the transcript, not in the composer.
