# Agent level files at scale

Run `pnpm dev:infra`, then `pnpm test:probes agent-level-files`. The [probe](../../../../../../../tools/qa/probes/agent-level-files/run.mts) creates its own database, exercises concurrent creates and Save Undo at both levels, and prints timing samples. Use the returned counts to check work wasn't skipped; the timing itself is not a pass threshold.
