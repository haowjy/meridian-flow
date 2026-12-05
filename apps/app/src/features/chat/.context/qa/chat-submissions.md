# Submission failure windows

Start with `./mf seed tools/mf/fixtures/chat-timing.json` on a mock stack.

On an owned mock stack, use a one-shot page fetch wrapper against the thread create or message admission POST:

- Hold create before dispatch, then send again from the addressed chat. Only create is sent until released; admitted writer turns retain send order. Repeat from an independent tab to check takeover.
- Compare a held POST with a lost answer (await the original request, then throw). Only the latter may be recovered through a committed lookup; don't label a synthetic 403 a real refusal.
- Hold admission past its 15 s deadline, or return a 429 with `Retry-After: 10` after a not-seen lookup. The composer keeps the words; replay must not create another writer turn.
- Hold create, archive its Work from another client, then release. Check recovery from the actual server rejection.

Reload prose plus a mention within the 250 ms draft debounce. Then type distinct drafts in two independent tabs and reload both. The device must not lose or exchange the held text.
