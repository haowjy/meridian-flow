# Runtime

Changing questions, Work actions, compaction or saved messages waiting for usage?
Run `pnpm test:probes ask model-work-mode runtime-compaction usage-waiting` on an
owned mock stack. The runtime DB suites cover Stop and hand-back, compaction repair,
and fork cutoffs.

## Prompt cache stability

- Everything in the baked system prompt (`loop/prompt/composed-system-prompt.ts`) must be static or last the lifetime of a session. Never put timestamps, live status, or per-turn mutable state into the system prompt; any new field requires certifying it in `CERTIFIED_STATIC_SYSTEM_PROMPT_FIELDS` (`context-builder.test.ts`).
- Never mutate a stored block's `content` (what `context-builder.ts` feeds the model) after it has been sent; UI-only live updates belong in `result` or custom display fields.
- Anything dynamic or mid-session (background task wakes, tool changes, Work switches, notifications) belongs in appended `<system_update>` turns, tool results, or invoked skills — never in the system prompt or earlier history turns.
