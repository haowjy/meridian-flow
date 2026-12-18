# QA tooling

A probe is `probes/<name>/run.mts`, called by `pnpm test:probes <name>`.
Start local Postgres with `pnpm dev:infra` for database probes.
Mark new probes with an empty `on-demand` file, or with `stack` instead if they
require an owned mock dev stack (`LIVE_TEST_MODEL= MODEL_PROVIDER=mock pnpm dev`). A probe without
`on-demand`, `stack`, `requires-env`, or `bench` runs in the no-argument baseline DB gate. CI's
`qa-probes` job runs `pnpm test:probes --all` with reduced CRDT fuzzer seeds (`TWO_EDITORS_SEEDS`,
`BLOCK_CHANGES_FUZZ_SEEDS`), while [Nightly Fuzz](../../.github/workflows/fuzz-nightly.yml) runs
full-seed `two-editors` and `block-changes-fuzz` nightly and on manual dispatch. `--all` adds
opt-in probes and skips stack probes when the checkout has no stack.
For an external dependency, add a `requires-env` file listing whitespace-separated environment
variable names. Without them `--all` skips the probe and a named run fails with setup instructions.
Pass arguments after `--` to a single named probe, for example
`pnpm test:probes block-changes-fuzz -- --seed 85`. Each probe defaults to a five-minute timeout
(30 minutes for `bench` probes; override with `PROBE_TIMEOUT_MS`).
Headless probes run concurrently (pool sized from `os.availableParallelism()`, with
`two-editors` split across seed ranges when invoked without arguments, `racedRemovals` running once
on the first slice, and output buffered per probe); stack probes run serially against the checkout's
mock stack.

Keep setup fixtures in [`./mf seed`](../mf/fixtures), not in prose. Browser checks
are indexed in [QA checks](../../docs/qa/README.md). Use scratch databases for
headless probes and this checkout's stack record for stack probes; never target
another checkout's database, and never use a live model unless the probe declares
`LIVE_TEST_MODEL` in `requires-env`.

For timing distributions add an empty `bench` marker alongside `stack`. Only a named run
selects a benchmark (not even `--all`). Use the shared
[measurement helper](probes/bench.mts) and document the timing boundary in the [index](probes/README.md).
