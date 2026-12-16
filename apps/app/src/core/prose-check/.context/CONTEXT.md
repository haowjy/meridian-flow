# Browser MELD prose check (`core/prose-check`)

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [runtime controller](../meld-runtime.ts)
- [device probe and failure record](../device.ts)
- [worker start and session](../worker-session.ts)
- [scoring scheduler](../check-scheduler.ts) and [ownership](../seats.ts)
- [worker entrypoint](../meld.worker.ts)
- [model spec](../model-spec.ts)
- [score cache](../score-cache.ts) and [ignore store](../ignore-store.ts)
- [local detector state machine](state-machines.md)
- [DIP worker frame route](../../../routes/meld-worker-frame.tsx)
- [export & upload guide](../../../../../../tools/meld-export/README.md)

## Lifecycle rules

- **One owner, held in one place.** Desktop shows at most one document on screen (main in Write,
  the side panel in Chat), and that editor owns the scheduler through
  [`seats.ts`](../seats.ts). Before this, ownership followed whichever editor mounted last, so a
  side or kept editor mounting or unmounting reset or stole the main pane's queue. A non-owner's
  enlist or release must never touch the queue.
- **One drain.** Only `pump()` starts a job, and it reads every gate itself. Every gate change
  calls it. A finishing job writes its result and calls `pump()`; it never decides whether the
  queue continues. Before this, each event decided for itself, and a Retry after a timeout left
  the queue stuck at "Scanning 0 of N".
- **One start attempt owns lock, transport and outcome.** `startWorker()` releases the Web Lock
  and removes the worker or frame on every exit but `ready`, and settles once. Only `failed`
  counts against a tier: a user's Off or a hidden tab during warm-up is not the device failing,
  and counting it blacklisted WebGPU after two toggles.
- **Device state is shared, worker state is not.** Install lives in the Cache API and On/Off in
  `localStorage`, so every tab re-derives on a `storage` event for `flow:meld-device-change` and
  on becoming visible; Off or Remove in one tab stops another tab's worker. There is no cross-tab
  RPC: the `flow:meld-worker` lock already keeps one worker per browser, held only by a visible
  tab. Download re-checks install inside the store lock, so two tabs' Downloads fetch the
  weights once.
- **The worker checks the cache exists before opening it.** `caches.open` creates an empty store,
  which would turn evicted files into a broken install instead of Not downloaded.

## ORT runtime assets

The Vite plugin in `apps/app/vite.config.ts` reads `onnxruntime-web`'s package exports for the
three entries the worker imports (`./jspi`, `./webgpu`, `./wasm`) and serves or emits exactly the
`ort-wasm-simd-threaded*.{mjs,wasm}` files they reference (the asyncify pair backs WebGPU when
JSPI is missing). The build fails if one is missing or `MELD_MODEL_SPEC.ortWasmBasePath` names
another version, so an ORT upgrade can't ship a runtime that 404s on the next device.

## Why WebGPU forces `numThreads = 1`

Emscripten-threaded ORT WASM deadlocks WebKit inside a Dedicated Worker (nested pthread helper workers spawned from a Worker never return from `InferenceSession.create()`, hanging >180 s on Safari 27.2 at both `t1` and `t4` on both `ort.webgpu.min.mjs` and `ort.wasm.min.mjs`). ORT still boots its threaded WASM runtime alongside WebGPU when `numThreads > 1` on an isolated page.

- Setting `ort.env.wasm.numThreads = 1` + `ort.jspi.min.mjs` + `Blob` unblocked Safari 27.2 WebGPU in a worker: 707–712 ms first score, 370 ms warm median/para, ~8.1 s for a 19-paragraph / 3,097-word chapter, 55–68 ms max load-time stall (0 gaps >50 ms during scoring), and 0 verdict flips across 39 reference paragraphs.
- Safari WASM-in-a-worker still deadlocks even at `numThreads = 1`, and main-thread WASM stalls the UI for 583–904 ms, so the DIP frame probe in [`device.ts`](../device.ts) gates non-Chromium WebKit out of Tier 2 CPU. It runs only when WebGPU is unusable or blocked: a capable GPU never pays the 2 s frame probe.

## Why JSPI + `Blob` external data

Passing a URL string to `InferenceSession.create()` does not stream weights: ORT's `loadFile()` still materializes `new Uint8Array(await response.arrayBuffer())` for files under 1 GB (3,203 MB peak physical RAM on Chrome WebGPU). Raw `Uint8Array` bytes peaked at 2,540 MB (1,646 MB steady), Blob object URL at 2,845 MB, and non-JSPI Blob direct at 2,764 MB.

- Only `ort.jspi.min.mjs` (`WebAssembly.Suspending`) with a Cache API `Response.blob()` streams external weights on demand: 2,182 MB peak / 1,385 MB steady on Chrome WebGPU (1,542 MB peak / 1,440–1,540 MB steady in follow-up chapter runs), 336–443 ms first score, and keeps Safari load-time stalls at 55–68 ms (vs 991–1,175 ms without JSPI).
- The CPU WASM tier (`ort.wasm.min.mjs`) does not use JSPI and passes a `Uint8Array` directly (1,960–2,636 MB peak / 1,120–1,317 MB steady on Chrome).

## Why CPU WASM runs in a `Document-Isolation-Policy` iframe

Multi-threaded ORT WASM requires `SharedArrayBuffer` (`crossOriginIsolated === true`), but setting `COOP: same-origin` + `COEP: require-corp` on Flow's top-level pages breaks WorkOS/Stripe sign-in and payment popups and bare presigned R2 `<img>` tags.

- Serving [`/meld-worker-frame`](../../../routes/meld-worker-frame.tsx) with `Document-Isolation-Policy: isolate-and-credentialless` isolates only the hidden iframe (`parent.crossOriginIsolated === false`, `iframe.crossOriginIsolated === true`, `worker.crossOriginIsolated === true`) while sharing the same-origin Cache API with the parent tab.
- Measured overhead vs an isolated top-level page on Chrome: parent main-thread stall 7–16 ms (vs 5 ms same-page); `t4` median 2,204 ms / 50.8 s chapter under machine load avg 12.7 (vs 2,031 ms / 44.9 s isolated); `t6` (the 12-core formula `cores >= 12 ? 6 : ...`) median 1,670 ms / 32.1 s chapter. Single-threaded `t1` without isolation takes 7,364 ms median / 158.6 s chapter and is gated out (`hardwareConcurrency >= 4` + DIP required).

## Why one `q4f16` file serves both backends

Plain `ort.wasm.min.mjs` (`ort-wasm-simd-threaded.wasm`, 14.2 MB) includes the `GatherBlockQuantized` CPU kernel; `ort.webgpu.min.mjs` and `ort.jspi.min.mjs` strip it (`ORT #33961`).

- Selecting the ORT JS entrypoint by tier (`ort.jspi.min.mjs` / `ort.webgpu.min.mjs` for WebGPU, `ort.wasm.min.mjs` for WASM) lets one 583 MB `q4f16` model serve both GPU and CPU instead of shipping a separate ~950 MB `q4m` CPU file.
- That saves ~367 MB of download, cuts CPU peak RAM from 4.24 GB to 1.96 GB, and matches `q4m` accuracy and speed (`t4` median 2,031 ms, 44.9 s chapter, `meanAbsD` 0.198, 0 flips across 39 reference paragraphs). Do not switch to `q2f16` (13–14/39 verdict flips and 2× slower on CPU).

## Score cache and ignore store

`buildScoreCacheKey(modelVersion, scoringVersion, maxTokens, canonicalHash)` in [`score-cache.ts`](../score-cache.ts) keys the disposable compute cache (`flow-prose-check` / `scores`, capped at 10,500 entries with oldest-1,000 pruning, cleared on Remove) by `(modelVersion, scoringVersion, maxTokens, sha256(canonicalText))`:

- `scoringVersion` invalidates cached scores when hotspot extraction or scoring logic changes without bumping `modelVersion` (so writers do not re-download 583 MB of weights).
- `maxTokens` must be part of the key because GPU (`512`) and CPU (`256`) truncate differently and produce different pooled `score` values.
- `canonicalHash` hashes `canonicalForMeld(rawText)`, and `canonicalHotspots` store UTF-16 `[start, end]` offsets in that canonical string (mapped back to raw block offsets via `canonToRaw` on read).
- Hotspots are projected through the current text's `canonToRaw` on every result, so a whitespace edit that keeps the hash re-places the underline; a combining mark after the span's end stays inside it.

Writer ignores live in their own IndexedDB database (`flow-prose-check-ignores` / `ignores`, [`ignore-store.ts`](../ignore-store.ts)) keyed only by `canonicalHash`, so cache pruning, GPU↔CPU fallback, `scoringVersion`/`modelVersion` bumps, and Remove never erase writer decisions:

- Stored span keys are `"${start}:${end}"` in canonical coordinates; identical paragraphs share one entry, while the finding id the editor sees is `"${blockId}/${key}"` so underlines, popover anchors and Ignore address one paragraph.
- Matching uses canonical interval overlap (`hotspot.start < end && start < hotspot.end`) rather than exact string equality, so an ignore survives minor hotspot boundary shifts when the same text is rescored under a different `maxTokens` (e.g. GPU 512 → CPU 256) or `scoringVersion`, without hiding unrelated hotspots elsewhere in the paragraph.
- Single ignore, bulk ignore (`addIgnoredFindingKeys`) and restore (`clearIgnoredFindingKeys`) batch into one IndexedDB write per unique `canonicalHash` and write `flow:prose-check-ignores-change` in `localStorage` so other tabs re-read ignores without rescoring.

## Marks in the text

The underline is the only mark in the prose (owner's call, like a spellchecker: no score in the margin). Every paragraph at 50% or more must carry at least one, so `extractMeldHotspots` always returns its highest window even below the `floor`. A paragraph at 50% or more can clear the 0.5 logit floor in no 4-token window, because the pooled score averages the top `rho` tokens wherever they sit. `isParagraphFlagged` in [`types.ts`](../types.ts) is the single definition of "flagged" (a scored paragraph with at least one unignored finding), read by the bubble, pill, Ask AI and editor marks: ignoring all findings on a paragraph removes it from the flagged set. The paragraph's score appears in the finding card that hovering or clicking an underline opens.

## Shipping a new model version

1. Export and verify in [`tools/meld-export/`](../../../../../../tools/meld-export/README.md) (`uv run meld-export`; fails unless `flipsAt05 == 0` and `meanAbsDrift <= 0.30` on the 39 reference paragraphs).
2. Upload the 4 artifacts (`model.onnx`, `model.onnx_data`, `tokenizer.json`, `tokenizer_config.json`) to `https://models.meridian-flow.com/meld/<version>/` (see the export README for R2 multipart upload).
3. Update `modelVersion`, `baseUrl`, `files` (`sizeBytes`, `sha256`), and calibration constants in [`model-spec.ts`](../model-spec.ts). Bumping `modelVersion` automatically isolates the new `flow-meld-${modelVersion}` Cache API store, deletes older `flow-meld-*` caches on install, and avoids stale IndexedDB score cache hits.
