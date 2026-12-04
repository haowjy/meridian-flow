# Mock pacing and startup defaults

Run an owned `MODEL_PROVIDER=mock pnpm dev` stack. Scope browser scripts by message with `./mf mock script ... --match "<message>"`; a global script can be consumed by a compaction or child.

- Set a sample with `chunkSize: 4, chunkDelayMs: 100` and stop mid-stream, then use `delayMs: 30000` and stop before output. Partial content may survive; no new chunks may reach the transcript after Stop.
- Send `./mf thread send <id> "large probe" --mock @tools/mf/fixtures/mock-large.json --timeout 120s` for long-transcript browser checks.
- Restart with `MOCK_MODEL_RESPONSE='{"lorem":{"words":123},"chunkSize":32,"chunkDelayMs":5}'`. One scoped override must not permanently replace the 123-word fallback. Malformed defaults or defaults with `toolCalls` or `times` must fail at startup.
- Set explicit mock tool call IDs for crash/replay checks; default `call_mock_<n>_<i>` numbering restarts with the process.
