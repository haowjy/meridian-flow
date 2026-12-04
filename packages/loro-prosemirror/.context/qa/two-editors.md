# Two editors exchanging delayed batches

```sh
pnpm --filter @meridian/loro-prosemirror exec tsx .context/qa/two-editors.probe.ts
```

Defaults: 20 seeds × 400 steps. Pass `1 400 85` to replay seed 85; a fourth argument salts peer IDs without changing the edit sequence. Loro's tie-break depends on those IDs. `HANDLES=1` reports leaked WASM handles; `MEM_EVERY=25` samples memory every 25 seeds.

Watch for divergence after batch exchange, Undo removing peer text, or an Undo/Redo burst restoring the wrong document. Redo can retain a second spelling of put-back text; count that separately from lost text.
