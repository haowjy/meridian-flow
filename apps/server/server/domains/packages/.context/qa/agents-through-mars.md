# Agent Save and spawned permission

Run `pnpm test:probes agents-through-mars` for the reader-version fixture on a scratch database. For the hosted path, run `LIVE_TEST_MODEL= MODEL_PROVIDER=mock pnpm dev` and `pnpm exec tsx tools/qa/agents-through-mars/server-gate.mts`. The empty override matters when the checkout has a live-test model configured. The gate removes its fixture package but leaves chats; use an owned stack. Watch for a failed per-Agent Save removing good Agents, or a spawned Reviewer acquiring write permission.
