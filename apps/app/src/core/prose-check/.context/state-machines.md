# Local detector lifecycle

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [runtime controller](../meld-runtime.ts): the tab's device state
- [worker start and session](../worker-session.ts): one start attempt, one running worker
- [model store](../meld-store.ts): download, install, Remove
- [scoring scheduler](../check-scheduler.ts): the owning editor's queue
- [ownership](../seats.ts): which editor owns the queue

Three machines. The device state is shared by every tab; the worker and the queue are per tab.

## Device state

Follows [Load status](../../../../../../.context/state-machines/load-status.md). It is never
stored per tab: `refresh()` derives it from the active Lingui locale (`i18n.locale === "en"`),
the Cache API (installed = all four files), the `flow:meld-enabled` preference and the failure
record. It runs at bootstrap, on `i18n` `"change"` events, when the tab becomes visible, and on
a `storage` event for `flow:meld-device-change`, which install commit, Remove and On/Off all write.
While this tab downloads, the download's outcome refreshes instead.

MELD is trained on English, so non-English locales emit `unsupported` (`reason: "language"`),
abort any active download and unload the worker without deleting cached weights, and hide all
AI check surfaces including the Settings row (unlike device-unsupported, which offers Remove).

```mermaid
stateDiagram-v2
  [*] --> unsupported: locale != "en", mobile, < 4 GB, or no usable tier
  [*] --> not_downloaded: en + capable, not cached
  [*] --> installed: en + cached

  not_downloaded --> downloading: Download or Retry
  downloading --> installed: outcome ok (this tab committed, or another tab had)
  downloading --> not_downloaded: outcome cancelled or failed (lastError)

  installed --> not_downloaded: Remove here or elsewhere, or files gone
  installed --> unsupported: locale != "en"
  unsupported --> not_downloaded: Remove (if capable), or locale -> "en" (not cached)
  unsupported --> installed: locale -> "en" (cached)
```

`installed` carries `enabled` (On/Off) and `runtime`:

```mermaid
stateDiagram-v2
  idle --> loading: scheduler asks for a score
  loading --> ready: start outcome ready
  loading --> idle: start cancelled (Off, hidden, Remove, view gone)
  loading --> idle: start failed, another tier eligible
  loading --> unavailable: start failed, no tier left
  ready --> idle: idle 3 min, hidden 5 s, Off, view gone
  ready --> idle: session failed, another tier eligible
  ready --> unavailable: session failed, no tier left
  unavailable --> idle: Retry (clears the failure record)
```

## Worker start

One attempt per `ensureSession()`: `startWorker()` acquires the `flow:meld-worker` Web Lock, opens
the transport (a module worker, or the hidden DIP frame plus a `MessagePort`) and sends `init`
under the warm-up timeout. It settles exactly once:

| Outcome | Cause | Failure record |
|---|---|---|
| `ready` | init and 8-token warm-up passed | no |
| `cancelled` | abort (Off, hidden, Remove, view gone), or the tab was hidden at start | no |
| `files_missing` | the worker found no model in the Cache API | no; state re-derives to Not downloaded |
| `failed` | init error, warm-up or frame timeout, worker error | yes, one count for that tier |

Every outcome but `ready` disposes the session, which releases the lock and removes the worker or
frame, including when the lock was the only thing held. After `ready` the session owns them; a
watchdog timeout, worker error or `device-lost` fails it (one count) and disposes it.

## Scoring queue

Desktop shows at most one document on screen: main in Write mode, the side panel in Chat mode.
That editor enlists a seat (`documentCheckSource.enlist()`) and owns the queue at once, with no
click. A seat that enlists while another owns waits and takes over when the owner releases, so the
Write/Chat swap works whichever editor mounts first. Kept editors are not active and the Notepad
popout has no pane, so neither enlists; they show plain word count. Only the owner's `update`
feeds the queue, and only the owner's release changes it: a new owner starts from its own document,
the way a document switch does. With no owner for 2 s the worker unloads. Per block:

```mermaid
stateDiagram-v2
  [*] --> too_short: < 40 words
  [*] --> queued: cache lookup pending or missed
  queued --> scored: cache hit
  queued --> scoring: pump() picks it
  scoring --> scored: job finished, same text and tokens
  scoring --> queued: job cancelled or failed
  scored --> stale: edited (canonical text changed)
  queued --> stale: edited
  stale --> queued: typing paused 2.5 s
  stale --> scored: text back to what it was scored for (Undo)
```

Each block keeps its last score through edits, so Undo restores it at once instead of waiting out
the typing pause and a lookup. Writer ignores live in [`ignore-store.ts`](../ignore-store.ts) keyed
by canonical text hash, independent of the score cache: single ignore, bulk ignore and restore
persist to IndexedDB in one write per unique hash and signal other tabs through
`flow:prose-check-ignores-change` in `localStorage` so they re-read ignores without rescoring.
The pill's "N/M" while checking counts only blocks waiting on the
worker: a stale block or a cache lookup is not a scan. While a lookup batch is in flight the
scheduler holds its snapshot, so a cached chapter goes from "AI check" straight to its count.

`pump()` is the only place a job starts. It starts one when nothing is in flight, an owner and view
exist, the detector is installed, on and not unavailable, the tab is visible, the queue is not
paused, the 2 s mount hold is over, and typing has paused (2.5 s after the last edit) on either
tier. GPU scoring delays the page's own frames in the GPU process: keys typed during a GPU scan
took two frames (Event Timing median 32 ms against 16 ms with the detector off) with no input
delay and no main-thread long task, and holding the GPU queue while the writer types brings them
back to one. View, blocks, runtime
state, visibility, Pause/Resume, both timers, cache lookups and finished jobs all call `pump()`.
A finished job only writes its result; it never decides whether the queue advances. `nextBlock()`
picks the edited block first, then the first ready block from the top of the editor's scroll
viewport onward (wrapping to the start of the document); it reads the viewport only when more than
one block is ready, so scrolling and typing in a scored document pay no layout cost.

Each tier (`tier1` WebGPU, `tier2` CPU) allows 2 failures in 7 days in
`flow:meld-backend-failures`, scoped by `navigator.userAgent`, before it is skipped. A score that
fails on Tier 1 retries once on Tier 2 when Tier 2 became the eligible tier.
