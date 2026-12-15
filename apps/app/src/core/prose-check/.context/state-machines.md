# Local detector lifecycle

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [runtime controller](../meld-runtime.ts)
- [model store](../meld-store.ts)
- [scoring scheduler](../check-scheduler.ts)

Follows [Load status](../../../../../../.context/state-machines/load-status.md): capabilities and Cache API are checked once at bootstrap, the 553 MB model is downloaded once into Cache API, and the worker loads on demand under a visible-tab Web Lock (`flow:meld-worker`) and unloads to `0 MB` when idle, hidden, disabled, or outside prose views.

```mermaid
stateDiagram-v2
  [*] --> checking: subscribe (state is null)
  checking --> unsupported: mobile, < 4 GB RAM, no fast compute, or not installed & all tiers blocked
  checking --> not_downloaded: capable & not cached
  checking --> installed_idle: cached & an eligible tier exists
  checking --> installed_unavailable: cached & all capable tiers blocked

  unsupported --> not_downloaded: remove (if capable, clears caches)

  not_downloaded --> downloading: download (or retry, which clears failures first)
  downloading --> installed_idle: 4 files verified in Cache API
  downloading --> not_downloaded: cancelDownload, remove, or error (sets lastError)

  installed_idle --> installed_loading: scoreParagraph (enabled, visible prose view, uncached >= 40-word block)
  installed_loading --> installed_ready: Web Lock acquired + ORT init + 8-token warmup passed
  installed_loading --> installed_idle: unloadWorker (hidden 5s, disabled, left view) or Tier 1 failed -> Tier 2 eligible
  installed_loading --> installed_unavailable: last eligible tier failed

  installed_ready --> installed_idle: idle 3 min, hidden 5s, setEnabled(false), left view, or Tier 1 failed -> Tier 2 eligible
  installed_ready --> installed_unavailable: last eligible tier failed (device-lost, error, or watchdog)

  installed_unavailable --> installed_idle: retry (clears failure record, selects best eligible tier)

  installed_idle --> not_downloaded: remove (wipes Cache API + IDB score cache)
  installed_loading --> not_downloaded: remove
  installed_ready --> not_downloaded: remove
  installed_unavailable --> not_downloaded: remove
```

`installed` carries an orthogonal `enabled: boolean` persisted in `localStorage` (`flow:meld-enabled`, default `true`), alongside `runtime: "idle" | "loading" | "ready" | "unavailable"`. Calling `setEnabled(false)` calls `unloadWorker()` (moving `loading` or `ready` to `idle`), while `unavailable` stays `unavailable` until `retry()`.

Each tier (`tier1` WebGPU, `tier2` CPU) allows at most 2 failures within a 7-day window in `localStorage` (`flow:meld-backend-failures`, scoped by `navigator.userAgent`) before `selectBackend()` skips it. During `scoreParagraph()`, a Tier 1 failure transitions through `installed_idle` (with `backend: "cpu"`) and immediately re-enters `installed_loading` on the retry attempt; failures outside `scoreParagraph()` (such as `device-lost`) rest in `installed_idle` until the next score request.
