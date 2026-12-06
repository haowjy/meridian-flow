# Probe arguments

`pnpm test:probes <name> -- <args>` forwards arguments to one probe.

- `block-changes-fuzz -- --seed 85` replays a failure. Use `--start` and `--n`
  to split a longer run, `FUZZ_TRACE=1` for room diffs and `FUZZ_OFF=split,join`
  to isolate edits. Text duplicated by an unread removal is counted separately
  from lost work.
- `two-editors -- 1 400 85` runs one seed starting at 85 with 400 steps.
  A fourth argument salts the peer IDs without changing the edit sequence.
  `HANDLES=1` reports outstanding WASM handles; `MEM_EVERY=25` samples memory.
- `change-grouping -- <chapters> <rewrites>` measures another corpus instead
  of the bundled sample. `doubles alone` counts change groups that, applied alone,
  show a sentence twice although it appears once in each input. Use `DETAIL=1`
  to print the blocks involved. The count is a measurement, not a threshold.
- `direct-put` needs `S3_ENDPOINT`, `S3_ACCESS_KEY`, and `S3_SECRET_KEY` for a
  disposable S3-compatible store. It defaults to bucket `probe-direct-put`;
  set `S3_BUCKET` to choose another disposable bucket. Set `PROBE_ORIGIN` to the
  app's origin when checking the hosted bucket. `-- --serve 5190` adds a browser
  upload to the headless signing, copy and CORS checks.
- `bash-live-bench` benchmarks how a live model uses `bash` versus ordinary
  document tools on the 4-chapter fixture in `tools/mf/fixtures/bash-live-bench.json`.
  Start a live-model stack (`LIVE_TEST_MODEL=deepseek-flash pnpm dev`), then run
  `LIVE_TEST_MODEL=deepseek-flash pnpm test:probes bash-live-bench`.
  Optional args after `--`: `--runs 3`, `--task id1,id2`, `--max-cost 0.90`,
  `--out /tmp/bench.json`. Set `PROBE_TIMEOUT_MS=600000` for slow runs.
