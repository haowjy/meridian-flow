# Runtime

Changing questions, Work actions, compaction or saved messages waiting for usage?
Run `pnpm test:probes ask model-work-mode runtime-compaction usage-waiting` on an
owned mock stack. The runtime DB suites cover Stop and hand-back, compaction repair,
and fork cutoffs.
