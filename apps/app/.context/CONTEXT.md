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

Keep server config out of isomorphic imports so client bundles never fail or leak
server env. Navigate to `/end-session` with a full document load: the provider's
redirect crosses origins and fails CORS in a fetch. Register `MERIDIAN_WWW_ORIGIN`
with WorkOS as a sign-out redirect before enabling it ([go-live order][signed-out]).
[Account lifetime](../src/client/account/.context/state-machines.md) owns local
copy retirement and session-change fencing.

Dev auth is a runtime gate: the production-client profiler serves a production
build in a development runtime. A new `/api` route must be declared in
`api-route-ownership.ts`, or the local proxy can send AuthKit's callback to the
API server. Ignore the generated `logs/` tree in Vite without ignoring similarly
prefixed siblings.

[signed-out]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/public-site.md#signed-out-visitors-land-on-the-page

## State and transport seams

- Passive Query readers share the live query function with `enabled: false`;
  `skipToken` replaces it, and `prefetchQuery` and `fetchQuery` ignore `enabled`.
  A read that must wait stays out of the prefetch set. A cache subscription that
  sets React state listens only to `updated`, plus `removed` when its state must
  clear on account close: other events can fire during another component's render.
- Change a chat favorite only through its command, never a store-local copy.
- Only the composer rebinds the current chat's Work, so navigation and sidebar
  browsing never mutate chat scope ([Work model][work-model]). A missing catalog
  title doesn't withhold the bound ID; No Work is a project row, not a member of
  the named Work catalog.
- Chat submissions witness admission, not offline AI execution or thread
  replication. See the [submission guide](../src/client/chat-submissions/AGENTS.md).
- AI-reply Undo authority lives on the receipt (not the document session, which
  owns typing Undo), because a reply can span multiple documents and its ledger
  tracks what stays untaken ([Undo][undo]). Collaboration self-suppression
  compares the internal Meridian user ID, not the WorkOS ID.

## Live turns and transcript references

Use the shared turn model for live and settled replies so streaming and settled
blocks render identically without flicker; partial blocks are a status, not a
second view. See [turn composition](../src/features/chat/.context/turn-composition.md).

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
synthetic turn. A snapshot older than an acknowledged send must not remove its
row; don't compare run resume cursors with snapshot sequences. Reject stale reads
before publishing cache or lifecycle effects.

Don't subscribe to or fetch a chat before its creation is admitted, and never
rewind a run cursor.

## Client-led creation and navigation

Keep a failed creation at the address the writer opened; Retry keeps the same IDs
and reconciles ambiguity in place. Chat IDs resolve by snapshot, including
children absent from the primary list. Canonicalization and repair replace only
their own captured entry. An unavailable explicit destination parks its host
rather than swapping in a remembered default. Route structure, project library
entry, and main vs. side history live in [entry and navigation][entry-nav].

## Authenticated shell and settings

The account lifetime never imports from `features/`. Keep the account hooks
outside the modules that build its providers to avoid an import cycle. Account
replacement fences the old lifetime synchronously; don't wait for rehydration to paint.

Only confirmed settings are cached and relayed; the account-stamped first-paint
cache supplies theme only when there is no server seed. Text size stays
device-local because screens need different sizes; `?locale=` seeds local language
and yields to an explicit selection ([state-tier contract][state-tiers]).

## Shared presentation rules

Send announcements through the shared live region and shortcuts through the
registry (copy and Lingui rules are in [app rules](../AGENTS.md) and
[visual conventions](visual-conventions.md)). Keep the base-layer pointer for
clickable controls through shadcn refreshes; manuscript links remain text under
the caret. App-moved focus shows a ring only for keyboard input; focus on a
navigation heading never rings.

QA fixtures write documents through `./mf seed` or `./mf doc put`, never CRDT
content or derived `document_blocks` rows straight into the database. A phone probe needs a coarse
pointer; narrowing a fine-pointer window still gives the desktop shell.

## Showing a saved file

The server chooses `drawUrl`; Download uses the original, even when a preview is
drawable. Don't infer display support from MIME in the app. A failed decode gets
one URL refresh, then a file card; its Download re-signs without retrying the
broken image. Retry is for a failed signed-URL request.

## Import activity

[Import](../src/features/import/AGENTS.md) belongs to the account, not the tree
that started it. A failure without an owning document or panel may toast; success
never toasts, because progress lives on the Import button ([Import and Export][import-export]).

[work-model]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/model.md
[undo]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/undo.md
[entry-nav]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/entry-and-navigation.md
[state-tiers]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/architecture/state-tier-contract.md#account-and-device-settings
[import-export]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/import-and-export.md
