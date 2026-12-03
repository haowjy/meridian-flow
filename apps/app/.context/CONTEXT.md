# @meridian/app — architecture and conventions

This reference records cross-module contracts for the frontend shell. Directory-local
guides carry feature rules; visual details live in [visual-conventions.md](visual-conventions.md).

## Browser records

`src/client/storage/browser-record.ts` owns best-effort JSON records with a
version/account/scope/payload envelope. Domain parsers treat malformed or
wrong-account records as absent; `undefined` means absent/invalid and
`null` may mean explicitly empty. Features own transitions and LRU. Old
formats are absent rather than migrated. Settings first-paint cache and raw
boot-script preferences are separate from this envelope.

## Server config, auth, and watcher boundaries

`src/server/config.ts` is server-only. It parses `APP_ENV`, `LOG_LEVEL`, the WorkOS
redirect URI, and `MERIDIAN_WWW_ORIGIN`; isomorphic helpers keep guarded environment reads local instead of
importing server config. Auth is WorkOS AuthKit: the hosted callback mints the
sealed `wos-session` cookie and logout clears it. `/logout` runs in the browser: it builds an
account lifetime for the session's account and runs its sign-out (`clearForSignOut`: deliver,
then delete every copy, or "Couldn't log out" with Retry), the same one the menu runs ([Account
lifetime](../src/client/account/.context/state-machines.md)), then loads `/end-session` as a
full document. Without JavaScript `/logout` ends nothing. `/end-session?account=` names the WorkOS
user id (`AuthMeResponse.user.externalId`); `/end-session` ends the session on the server unless
that id isn't the session's (`getAuth().user.id`), when it goes to `/`: an account signed in
since stays signed in. The comparison is local to the request,
so there is no case where it can't tell; reach it only as a full document, never
by a client-side navigation: `signOut()` redirects to api.workos.com, which a `fetch` fails on
CORS. It passes `returnTo` = `MERIDIAN_WWW_ORIGIN` when set, otherwise `/login` on the request
origin, and that URL must be registered in WorkOS as a sign-out redirect. With no WorkOS session
it redirects there itself, because `signOut` would loop on an absolute `returnTo`.

`MERIDIAN_WWW_ORIGIN` also receives signed-out `/`; set it only once the landing page is
live ([go-live order][signed-out]). Other signed-out paths still go to sign-in and back,
and `/signup` opens WorkOS sign-up for the landing page's Start writing.

[signed-out]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/public-site.md#signed-out-visitors-land-on-the-page

`DEV_AUTH_BYPASS=1` skips all of that: `meridianAuthkitMiddleware` makes every
request the dev user before it touches AuthKit or any `WORKOS_*` setting, and
`signOut` just returns to `/`. The rule lives in `@meridian/contracts/dev-auth`
and is read from raw `process.env`; the setting throws unless `NODE_ENV` is
`development` and `APP_ENV` is unset or `dev`, and `scripts/validate-start-env.mjs`
refuses it under `NODE_ENV=production`. The gate is at runtime, not
`import.meta.env.DEV`, because the production-client profile serves a production
build with `NODE_ENV=development`.

The generated repository `logs/` tree is ignored by Vite's watcher, including
descendants but not similarly prefixed siblings. Do not weaken that boundary.

The dev API proxy (`apiHttpDevProxyPlugin`) skips WebSocket upgrades, which go
through Vite `server.proxy`. Its explicit route-owner inventory keeps
`/api/auth/callback` in TanStack Start and forwards the
rest of the server-owned auth family, including `/api/auth/me`, to `apps/server`.
The production-client profiler uses that same route-owner inventory in
`scripts/profile-dev-stack.ts`: app-owned routes and built assets go to the
built Nitro server, while server-owned HTTP and WebSocket paths go to the paired
dev server. The built client is production code; the local Nitro runtime stays
in development mode so the dev auth bypass and debug routes remain available. The launcher requires the
dev-stack marker, a dev application environment, and a local API
origin before it can make that override. It owns the Nitro child, gateway,
proxied HTTP transactions, and upgraded sockets as one lifetime: any child,
bind, gateway, or signal exit tears down the rest. Signal handling stays in
place through teardown so a repeated signal accelerates child termination
instead of escaping that lifetime.

## State and transport seams

The visual layer reaches the substrate through public store/query/transport
ports, not adapter internals:

- `ThreadStoreState`/`ThreadStoreActions` own per-thread turns and actions;
  features import through `@/client/stores`. `ThreadCachePort` keeps list and
  snapshot projections in React Query while per-thread turns stay in the store.
- Renaming a chat or a project, and pinning, deleting or restoring a chat, are
  command-driver kinds (`chat_rename`, `project_rename`, `chat_favorite`, `chat_delete`,
  `chat_restore`); `useProjectThreads`, `useProjectChatFeed` and `useProjectList` show the
  unsettled change over what the server last returned.
- `useRebindThreadWork` is the one explicit composer-only Work rebind adapter.
  Work management and navigation never invoke it. The local choice and a live
  Work-context signal use the same cache patch for the thread list and snapshot.
  The catalog supplies a name, never permission to publish the bound ID.
- React Query owns project/thread/Work lists and HTTP snapshots. Passive readers
  share the host query options with `enabled: false`; never replace a live
  query function with `skipToken`. `prefetchQuery` and `fetchQuery` ignore
  `enabled`, so a read that must wait is gated by leaving its key out of what
  the reader prefetches. A query-cache subscription that sets React state
  listens to `updated` and `removed` only: `added` and `observerResultsUpdated`
  fire inside another component's render, and `updated` alone misses
  `removeQueries` (account close). Any transition that affects the sidebar's
  chat lists invalidates their feed through the project/work projection seams;
  a run, question or status change made by another client arrives as the
  project channel's `project-chats-hint`, which refetches the project's chat list. Favorite
  commands share one normalized project/thread authority across index and Work
  rows. The project store keeps the account clock and inserts confirmed creations
  into the project-list cache; it owns no second project list.
- `useWorks` exposes named catalog Works plus `noWork`. The new-chat composer's
  initial prospective choice is the first active (then first available) named
  Work, or No Work. The Work catalog never contains No Work, and Work management
  has no project-wide selection state and never resolves, repairs, or changes a
  chat binding.
- `ThreadTransport` (`@meridian/thread-client`) is the subscribe/cancel port;
  runtime uses the package's `ThreadSocketClient`, composed in
  `src/client/providers/TransportProvider.tsx`. The server event journal
  supplies replay across restarts.

Account-stamped chat submissions are acknowledged-submission witnesses, not
thread replicas or offline AI runtime. The first-send journal records the exact
structured authoring snapshot before navigation; acceptance retires it,
rejection stays on its row, and ambiguity retains it for replay. See the
[submission guide](../src/client/chat-submissions/AGENTS.md).

Receipt Undo is the AI reversal
authority. `DocumentSession` owns collaboration state only, with no parallel
safety-notice presentation model. Collaboration self-suppression uses internal Meridian `UserId`, not
the WorkOS external identity.

## Live turns and transcript references

The turn reducer (`@meridian/thread-client`, `src/turns/`) is shared with `./mf`.
It maps sequenced AG-UI events into the `TurnStore` port; the thread store is its
adapter and owns one reducer instance. Optimistic reconciliation, cache
invalidation, thread-list patches, seq floors and the interrupt response UI stay
here. Live and settled assistant turns share the same `Turn` rows; partial blocks
are an in-flight status, not a second view model. `viewTranscript` (same package)
partitions blocks into ordered Process/Text/Artifact items, with Process
collapsed in place and Text/Artifact visible. Run state (`RunState`) is held per
chat in the thread store and read only through the package's selectors. See the
[chat guide](../src/features/chat/AGENTS.md) and
[composition reference](../src/features/chat/.context/turn-composition.md).

Transcript syntax and attachment authority are separate. `@meridian/markup`
parses wikilinks, but only an exact submitted `(documentId, uri)` grants
attachment occurrence navigation. Other follows go through the host link
follower and its resolution cache; a shown link registers with the surface's
single batched requester, and a relative chat link without a base is plain text,
not a link role or tab stop. Occurrence offsets refer to the original serialized
message, not decoded mdast; code/raw HTML remain inert. Keep authorized content
in one source block and map entity/backslash-decoded text with CommonMark's own
decoder; a regex scanner or second wikilink tokenizer will drift from the wire
grammar. Static writer turns parse once with the canonical codec's presentation source
map. Exact source ranges grant chip and skill identity; live resolution and the
host's openability policy travel through React context. Streaming turns never
receive presentation metadata, and unchanged prose never infers identity from a
label.

Removing a composer reference changes the draft, not Uploads. Upload deletion
is explicit; duplicate references and Undo/Redo must not revive a deleted file.
Same-identity Change retains intake provenance, while a new destination does not
inherit the former upload. The composer exposes intake but no file-deletion port;
removal is one history unit, and cleanup never lives in a reference menu,
transaction observer, or timer.

## Wire and snapshot contracts

`@meridian/contracts/protocol` owns AG-UI payloads and sequenced wrappers;
thread entities use string IDs and ISO timestamps. Both transports emit the same
shape and the reducer consumes it.

Snapshot application is data-sync/transport recovery work, never a view effect.
`useThreadSnapshotSync` binds the chat's `ThreadSync` (`@meridian/thread-client/sync`), whose read path applies `applyRead` to the chat's `SyncedThread` (`syncedByThread`), reconciling server history with local optimistic rows.
HTTP sync runs on route activation, new run, and gap; WebSocket recovery applies
snapshots on reconnect/gap. A mounted snapshot hook owns addressed block-upsert
projection and refetches missing targets instead of creating synthetic turns.

A local user turn starts as `turn_local_*`. The message response is the identity
bridge to the canonical server ID and supplies a server-computed
`snapshotFloorNextSeq`; acknowledgement raises the thread floor so stale
snapshots cannot remove the row. Snapshot `nextSeq` and WebSocket sequences
share wire space. Stale snapshots are rejected before cache/lifecycle effects;
durable-only addressed frames advance their own floor. Run resume cursors remain
independent.

First-send creation stays pending through admission, then activates the mounted
projection before attaching the run controller. Cached turns render first.
Activity, run-state, and Work-binding listeners join only after pending creation
clears; none subscribe or fetch a missing thread.
The first snapshot that shows work in progress re-subscribes from its cursor; there is no per-run resume.
Account replacement fences the old lifetime and stale Query responses.

## Client-led creation and navigation

Project creation mints its public UUID, journals creation inputs, and navigates to
`/p/<uuid>/chats` before POST settles. The destination owns pending, failure,
same-identity Retry, and Discard; it never bounces to the library.

New-chat Send journals the message, mints local turns, selects the destination in
place, and lets the handoff persist create-or-get, admission, and run. Failure
stays on that chat. Retry reuses thread/message IDs; first-send ambiguity must
replay or reconcile in place rather than show lost-message recovery copy.

The authenticated root renders the project library, not a remembered project.
`/projects/new` is an overlay over that library. Every chat belongs to a
project; there is no project-less account composer. The account-home API and
last-active-project preference are gone; zero-project onboarding for a new
account is not decided here.

The project address is `/p/<project-id>`, where the UUID is stable across title
and slug edits. After it the path names the kind of main's item: `chats` (bare is
the new-chat composer, `chats/recent` the chat lane's Recent chats page,
`chats/<chat-id>` a chat), `editor` (bare, or `editor/<scheme>/<path>` for a
document) or `trash` (bare, or `trash/<document-id>`). The bare project route is
the new-chat composer. The Work scope is never in the address: it is a stored
per-project choice (`use-work-scope.ts`). Recognized query keys are `owner`,
`item`, `review`, `change` and `settings`; `review` is legal only with `item`,
and `change` only with `review`. `owner` (`work:<id>` or `lineage:<root-chat-id>`) appears
only on a Scratch document, whose path alone does not name its owner; a stray one is
dropped from the canonical href. `item` (`<draft-id>:<document-id>`) names the draft
item under review. Duplicate keys and
malformed encodings are invalid rather than normalized. Uploads belong to a chat
and have no Editor route. Every older shape (`/works`, `browse`, `?work=`,
slug-shaped project routes, `/project/<UUID>`, `screen`/`thread`/`scheme`/
`folder`/`path` queries) has no alias and renders "This destination is
unavailable". The grammar lives in `features/project/routing/project-address.ts`.

`ReadableProjectRoute` is the browser address parser and
`createProjectNavigation` owns history admission; keep route parsing and browser
history out of `client/project-shell/project-route.ts`. Chat UUIDs resolve by snapshot
identity, including subagents absent from the primary list. Main-destination
navigation pushes; the current chat (the side's chat beside a document) is browser-local and
writes no history; canonicalization and repair replace only while their captured
entry is still current. An unavailable explicit
target parks the requested host rather than falling through to a remembered
default. Desktop retains inactive child surfaces; phone may mount/unmount its
active leaf. Cross-project pending/error replaces the old project subtree, while
same-project failure parks the requested host. Work management is a dialog
(`ManageWorksDialog`) that shows one list at a time under Active, Archived and
Deleted.

## Authenticated shell and settings

`/_authenticated` mounts one unconditional composition, `AccountComposition`
(`client/account/account-composition.tsx`), around the imports provider and the page:
Query → connectivity → account lifetime → command driver → settings → failure log →
thread → transport → copilot → density. The lifetime (`account-lifetime.ts`) builds what one
account holds, only from `client/` and `core/`. The contexts and hooks that hand it out (account
id, `requests`, epoch signal, sign-out, tree lists, standings, removal, the session registry,
draft commands, presented documents) are in `account-context.tsx`, which imports the lifetime's
parts only as types: modules under the composition's providers import those hooks, so a hook
that lives with a provider makes an import loop. Two sit beside the object they hand out
instead, in modules that import nothing from the account: the live document opener's context
next to the opener (`core/editor/project-document-live-opener-context.tsx`), and the link
settlements' context in `client/link-settlements.ts`.
Never gate providers by pathname; conditional light and workspace branches once
dropped `ThreadStoreProvider` during transitions.
Account replacement synchronously fences the old lifetime before constructing the
new one; local rehydration does not gate initial render.

`AccountSettingsProvider` owns language, theme and Reply details.
Pending/failed setting commands own displayed intent; only confirmed
values are relayed or cached. Its account-stamped
first-paint cache contains confirmed snapshots only, and is used only when the
SSR server theme seed is unavailable (the seed wins). Text size is device-local.
`?locale=` is a local seed; explicit language commands take over. Settings is
the URL-addressable `?settings=<section>` overlay.

## Shared presentation rules

Every user-facing string flows through Lingui; locale resolution is centralized
in `src/lib/i18n.ts`. Use semantic tokens and the shared focus-ring,
visually-hidden, live-region, and keyboard conventions described in
[visual-conventions.md](visual-conventions.md). Announcements route through the
one shared live region fed by `useAnnouncement()`, and shortcuts belong in one
registry, not scattered `onKeyDown` handlers.

Clickable controls show the pointer cursor, because a dense app of quiet
controls shouldn't make the writer click to learn what is clickable. One
base-layer rule in `src/styles/globals.css` covers buttons, links and summaries,
minus disabled and `aria-disabled`, and components add no cursor utility. This
diverges from shadcn's defaults, so a shadcn refresh must keep it. Manuscript
links stay text under the caret.

Programmatic focus paints a ring only for keyboard input: navigation-focused
screen headings never ring. `moveFocus` in `src/lib/focus-follow.ts` pairs with
the app-wide focus-ring CSS for app-moved focus; Work archive focus uses it so
focus following a pointer command stays quiet.

E2E fixtures may seed relational project/Work/thread/context shells through the
authenticated API or SQL, but never write document content or the `document_blocks`
rows; the CRDT is authoritative and those rows are derived from it. Teardown removes the tree lists and relies on their cascades.

Related server contracts live in [the server context](../../server/server/domains/threads/.context/CONTEXT.md).

## Showing a saved file

Every saved file is displayed. An image browsers can't draw has a server-made
preview, which is what is drawn; a large JPEG, PNG or WebP has one too, but only for the model, and is drawn as the original. The read answers carry the original's URL (Download) and `drawUrl`,
what to draw: the preview, the original, or nothing. The server decides; the
client keeps no list of drawable types. The context viewer and the editor's
`image` and `figure` nodes draw `drawUrl`; with none, or when an unknown
binary, an image with no preview, or a decode failure leaves nothing drawable,
a `FileCard` shows name, type, size, Download. An `<img>` failure gets one
automatic URL refresh, then the card, and the editor then treats that picture
as undrawable: it keeps re-signing the card's Download before expiry and never
retries the `<img>`. Retry stays only for a signed-URL request that failed. Draft review opens any
binary draft (`DraftItem.binary`) in the same preview.

## Import activity

The authenticated app root owns one account-keyed import coordinator, so uploads continue after the initiating tree unmounts or the writer changes project. Imports have no surface of their own: the Import button in a destination section header carries a spinner or dot and opens a popover (`features/import/AGENTS.md`), and a phone reaches the same content in a sheet from its `+` menu. The app root also holds the one `FailureToaster` (`components/app/failure-toast.tsx`, on Sonner). A failure with no place on a document or in the import popup calls `notifyFailure`: top right on desktop, under the top bar on a phone, kept until dismissed or replaced by key. A success never toasts. The phone shell needs a coarse pointer (`usePhoneShell`): a 390px window with a fine pointer is the desktop shell, so a phone probe must emulate touch.
