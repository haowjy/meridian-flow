# QA tooling

A probe is `probes/<name>/run.mts`, called by `pnpm test:probes <name>`.
Start local Postgres with `pnpm dev:infra` for database probes.
Mark new probes with an empty `on-demand` file, or with `stack` instead if they
require an owned mock dev stack (`LIVE_TEST_MODEL= MODEL_PROVIDER=mock pnpm dev`). The no-argument run is the baseline DB gate. Manual CI uses `pnpm test:probes --all`.
`--all` adds opt-in probes and skips stack probes when the checkout has no stack.
For an external dependency, use `requires-env` listing its environment names.
Without them `--all` skips the probe and a named run fails with setup instructions.
Pass arguments after `--` to a single named probe, for example
`pnpm test:probes block-changes-fuzz -- --seed 85`. Each probe has a five-minute timeout.
Headless probes run concurrently (pool sized from `os.availableParallelism()`, with
`two-editors` split across seed ranges when invoked without arguments and output
buffered per probe); stack probes run serially against the checkout's mock stack.

Keep setup fixtures in [`./mf seed`](../mf/fixtures), not in prose. Browser checks
are indexed in [QA checks](../../docs/qa/README.md). Use scratch databases for
headless probes and this checkout's stack record for stack probes; never target
another checkout's database or use a live model.

For timing distributions add an empty `bench` marker alongside `stack`. Only a named run
selects a benchmark (not even `--all`); its default timeout is 30 minutes. Use the shared
[measurement helper](probes/bench.mts) and document the timing boundary in the [index](probes/README.md).
