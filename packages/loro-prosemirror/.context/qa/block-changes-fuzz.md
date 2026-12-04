# Seeded races across Draft, Live and Undo

```sh
pnpm --filter @meridian/loro-prosemirror exec tsx .context/qa/block-changes-fuzz.probe.ts --n 1000
```

Use `--seed N` for a single failure and `FUZZ_TRACE=1` for room diffs. For a broader check partition 10,000 seeds using `--start` and `--n`. `FUZZ_OFF=split,join` narrows edit kinds; `FUZZ_NO_PIECES=1` checks that the moved-text scenarios detect missing piece records.

Watch for divergence, lost writer words and text-move halves assigned to separate changes. Commands must sync only the returned changes, not their whole working copy; whole-copy sync can hide a missing row. Compare Undo by character ID, not spelling. Text shown twice is counted, not failed: Loro cannot undelete and the writer's words take priority over suppressing copies.
