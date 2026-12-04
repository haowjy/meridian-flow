# App contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [build and watch](../vite.config.ts)
- [account boundary](../src/routes/_authenticated.tsx)
- [provider ownership](../src/client/account/account-composition.tsx)
- [submission ownership](../src/client/chat-submissions/owner.ts)
- [route defaults](../src/router.tsx)

## Browser records

Feature parsers treat invalid, old-format and wrong-account records as absent rather
than migrating them. Reserve `undefined` for absent/invalid and `null` for an
explicitly empty value. The settings first-paint cache and boot-script preferences
are not feature records.

## Server config, auth, and watcher boundaries

Keep server config out of isomorphic imports. Navigate to `/end-session` with a full
document load: the provider's redirect crosses origins and fails CORS in a fetch.
Register `MERIDIAN_WWW_ORIGIN` with WorkOS as a sign-out redirect before enabling it
([go-live order][signed-out]). [Account lifetime](../src/client/account/.context/state-machines.md)
owns local copy retirement and session-change fencing.

Dev auth is a runtime gate: the production-client profiler serves a production
build in a development runtime. Vite and that profiler share the route-owner
inventory so AuthKit's local callback never reaches the API server. Ignore the
generated logs directory in Vite without ignoring similarly prefixed siblings.

[signed-out]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/public-site.md#signed-out-visitors-land-on-the-page

## State and transport seams

- Passive Query readers share the live query function with `enabled: false`;
  TanStack Query's skip token replaces the query function, and `prefetchQuery` and `fetchQuery` ignore `enabled`.
  A read that must wait stays out of the prefetch set. Cache subscriptions that
  set React state listen to `updated` and `removed`: other events can fire during
  render, and `updated` alone misses account close.
- Project and Work projections share one command authority for chat favorites.
  The project store does not maintain a second project list.
- Only the composer rebinds the current chat's Work. The local pick and a live
  binding event patch both list and snapshot; a missing catalog title doesn't
  withhold the bound ID. No Work is a project row, not a member of the named
  Work catalog. Management and sidebar selection never repair a chat binding.
- Chat submissions witness admission, not offline AI execution or thread
  replication. See the [submission guide](../src/client/chat-submissions/AGENTS.md).
- Undo authority lives on the receipt, not the document session. Collaboration
  self-suppression compares the internal Meridian user ID, not the WorkOS ID.

## Live turns and transcript references

Use the shared turn model for live and settled replies; partial blocks are a
status, not a second view. See [turn composition](../src/features/chat/.context/turn-composition.md).

Only an exact submitted `(documentId, uri)` grants an attachment occurrence. Its
offsets refer to the serialized message, not decoded Markdown. Use the codec's
source map and CommonMark decoding; a second tokenizer will drift. Code and raw HTML
stay inert. Streaming content has no authored occurrence metadata. Without a base,
relative chat links are text, not disabled link controls.

Removing a reference edits the draft, not Uploads. Undo, Redo and duplicate
references cannot revive explicitly deleted files. A change that keeps the same
identity keeps intake provenance; a different destination never inherits it.

## Wire and snapshot contracts

Snapshot application and block-upsert recovery belong to transport/data sync,
not view effects. A missing target requests authoritative history, not a
synthetic turn. The HTTP admission response maps `turn_local_*` to the server ID
and raises the snapshot floor before a stale read can remove the acknowledged
row. Snapshot and socket sequences share wire space; run resume cursors do not.
Reject stale reads before publishing cache or lifecycle effects.

First-send creation activates the mounted projection after admission and before
joining the run. Nothing subscribes or fetches the missing chat. The first
accepted snapshot that shows work in progress joins from its cursor; later
reads never rewind it.

## Client-led creation and navigation

Keep a failed creation at the address the writer opened; Retry keeps the same IDs
and reconciles ambiguity in place. The authenticated root is the project library;
there is no project-less composer. The Work scope isn't part of a project
address, and older route grammars have no aliases. Chat IDs resolve by snapshot,
including children absent from the primary list. Main navigation pushes;
the side's current chat writes no history. Canonicalization and repair replace
only their own captured entry. An unavailable explicit destination parks its host,
rather than swapping in a remembered default.

## Authenticated shell and settings

The account lifetime builds from [`client/`](../src/client) and [`core/`](../src/core) only. Keep the account hooks
outside the modules that build its providers to avoid an import cycle. Account
replacement fences the old lifetime synchronously; don't wait for rehydration to paint.

Only confirmed settings are cached and relayed; the account-stamped first-paint
cache supplies theme only when there is no server seed. Text size is device-local.
`?locale=` seeds local language and yields to an explicit selection.

## Shared presentation rules

Send user copy through Lingui, announcements through the shared live region,
and shortcuts through the registry. See [visual conventions](visual-conventions.md).
Keep the base-layer pointer for clickable controls through shadcn refreshes;
manuscript links remain text under the caret. App-moved focus shows a ring only
for keyboard input; focus on a navigation heading never rings.

E2E fixtures may seed relational shells but never CRDT content or derived
`document_blocks`. Tear down through the tree lists. A phone probe needs a coarse
pointer; narrowing a fine-pointer window still gives the desktop shell.

## Showing a saved file

The server chooses `drawUrl`; Download uses the original, even when a preview is
drawable. Don't infer display support from MIME in the app. A failed decode gets
one URL refresh, then a file card; its Download can re-sign without trying the
broken image again. Retry is for a failed signed-URL request.

## Import activity

[Import](../src/features/import/AGENTS.md) belongs to the account, not the tree
that started it. A failure without an owning document or panel may toast;
success never toasts.
