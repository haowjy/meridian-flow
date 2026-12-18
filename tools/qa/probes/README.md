# Probe arguments

`pnpm test:probes <name> -- <args>` forwards arguments to one probe.

- `block-changes-fuzz -- --seed 85` replays a failure. Use `--start` and `--n`
  to split a longer run (`BLOCK_CHANGES_FUZZ_SEEDS` sets `--n` when invoked without
  arguments; default 100), `FUZZ_TRACE=1` for room diffs and `FUZZ_OFF=split,join`
  to isolate edits. Text duplicated by an unread removal is counted separately
  from lost work.
- `two-editors -- 1 400 85` runs one seed starting at 85 with 400 steps
  (`TWO_EDITORS_SEEDS` overrides the 20-seed default when invoked without arguments).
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

## Writer benchmarks

Use an isolated checkout with agent-browser (Chromium) and an owned stack:
`LIVE_TEST_MODEL= MODEL_PROVIDER=mock pnpm dev --production-client`. The server is always in
development mode. Each setup **replaces manuscript/Long Chapter** in the default Space with
300 or 1,000 paragraphs and makes 20 or 60 mock edits in Long Revision. Seeding,
derivation and browser startup are outside the measurements.

- `pnpm test:probes review-typing`: real x and Enter keydown to the next frame in the
  first changed paragraph, inline and side by side. Six warm-ups then 60 samples per key. Backspace
  rejoins the split outside the measurement. Does not wait for server persistence.
- `pnpm test:probes open-chapter`: click the chapter in the chat's change list to the
  first frame with its draft text and all paragraphs in the side panel. Warm browser
  profile (12 opens discarded, then 40 samples); includes local server work on the critical path,
  not page navigation, switching layout or subsequent background sync.

Compare **workMedian** for small changes, **median** for responsiveness. Both are ms.
The total (median, p95, samples) runs from the input timestamp to a MessageChannel task
posted from the first eligible requestAnimationFrame callback, so it includes the wait for
that frame and the frame's style, layout and paint: what the writer waits for. Work (workMedian,
workP95, workSamples) uses Chromium trace thread CPU timestamps from capture through a
MessageChannel task posted by that callback. It includes main-thread style, layout and
paint but not the idle wait, compositor or GPU. It can include unrelated tasks. Neither clock measures display presentation. Unlike long-frame
entries, thread timestamps cover even sub-frame edits.

Samples and paths align by index. Percentiles interpolate between sorted values at
(n − 1) × p. A last-quarter median more than 10% below the first warns of possible
warm-up drift; inspect the ordered samples. No pass threshold. Set `MERIDIAN_CONTEXT_BENCHMARKS_DIR` to the
directory from `meridian context benchmarks` outside Meridian. Without it, rows only print.
Otherwise each named run adds one TSV under `timings/<name>/`.

Run on demand and before releases, never in CI. Alternate A/B/A/B back to back; restart the
stack after changing checkout contents. Compare only like workloads, scenario versions,
machine fingerprints (including power), builds and browser versions/modes. Check competing
stacks and load. Bump the scenario version when the fixture or measurement changes.
