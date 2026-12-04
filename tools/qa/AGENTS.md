# QA tooling

A probe is `probes/<name>/run.mts`, called by `pnpm test:probes <name>`.
Mark new probes with an empty `on-demand` file, or with `stack` instead if they
require an owned mock dev stack. The no-argument run is the baseline DB gate.
`--all` adds opt-in probes and skips stack probes when the checkout has no stack.
Wire CLI arguments after `--` to a single named probe.

Keep setup fixtures in [`./mf seed`](../mf/fixtures), not in prose. Browser checks
are indexed in [QA checks](../../docs/qa/README.md). Use scratch databases for
headless probes and this checkout's stack record for stack probes; never target
another checkout's database or use a live model.
