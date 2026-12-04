# Stop and hand-back in the composer

Run `./mf seed tools/mf/fixtures/chat-timing.json` on a mock stack. With a delayed reply, queue a second message and press Stop: only the pressing tab's composer gets its unconsumed words back. Reload it and check the words appear once; compare a second tab that never saw the queued message.
