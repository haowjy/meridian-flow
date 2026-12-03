# @meridian/server — Architecture

How the API server is composed, how runtime events flow to WebSocket clients,
and the conventions for extending the server without bypassing domain seams.

## Composition root

`server/lib/compose.ts` builds the production graph in `createProductionApp`.
Routes get `AppServices`. The constructor returns PostgreSQL listener starters
and fixture handles separately, so the route contract need not expose them.

`server/lib/app.ts` binds the database and event sink and owns the listeners and
recovery scheduler as they start. `getApp()` gives each server process or Nitro dev
worker one graph; replacing the worker builds a new graph. The startup plugin
starts the graph without importing a route. Startup rollback, Nitro's `close` hook
and process signals use one stop; listeners that finish starting after a sibling
fails are still released.

Composing the app (`lib/app.ts`, `recovery-scheduler.ts`) also starts recovery polling for
durable delivery outboxes; the startup plugin does not. A Work-context
refresh is queued only for threads whose primary `thread_works` membership points
at the changed Work; the rendered block describes that current Work only. These
notices receive a non-blocking post-commit wake for low-latency idle-thread
delivery and a one-second startup/poll sweep for crash and cross-process
recovery; delivery failure is logged and never changes the committed Work
mutation result.

## Project write keys

Pass the project or account owners to the transaction runner so it can take
[write keys](../server/shared/.context/write-keys.md) before any other lock.

## Project route surface

upstream-parity routes under `server/routes/api/projects/` keep the upstream
`project` URL and service vocabulary at the API boundary. Meridian product UI
can call the concept "project workspace"; server code preserves the copied route
shape for parity and lower merge risk.

The shipped route surface covers:

- Project CRUD, the works list, the Work routes (archive, unarchive, delete, restore,
  its drafts), work threads, project thread list/create, the flat project chat
  feed, presses, imports, document-link resolution, and the context queries
  (sources, trash, chat uploads, copy).
- Account settings store appearance, remembered composer setup and favorites. A PATCH
  replaces each field it names, including the whole `composerSetup` or favorites list,
  and leaves omitted fields alone. The setup is a writer preference, not a thread
  default: handoffs and spawns never read or write it.
- Project export as a ZIP, with its advisory preview.
- [Outputs](../server/domains/outputs/.context/CONTEXT.md): author routes check
  Space roles; public routes check the slug or bearer token and serve only
  the published snapshot.
- Global thread list/create, snapshot, delete/restore, turn cancel, model-request debug,
  turn-context preview, and owner-gated favorite/read desired-state mutation.
- Writer-message routes authenticate and delegate replay, exact block/reference
  admission, persistence, provenance, retirement, and late image degradation to
  the runtime `UserTurnAdmission` owner.
- Authenticated `PUT /api/threads/:threadId/work` rebinds an owned thread through
  the shared thread-domain transition, running or idle. The rebind never waits for a
  reply: a running reply picks the change up at its next delivery boundary through the
  inbox's `work_context_refresh`, as for the model's own `work.switch`, and the response's
  `contextUpdate` is `pending` until then. Unavailable or unauthorized resources found
  during preflight remain concealed. A target lost under the lifecycle lock returns a
  refreshable conflict, while integrity and infrastructure failures stay distinct.
- Project document-link resolution for wikilinks, rooted paths such as `/kb/Kael` and
  paths relative to the containing document.
- Builtin agent catalog, readiness, and unknown
  route handling.

Project-scoped handlers gate through `requireSpaceRole` or `requireProjectOwner`
(`server/domains/projects/project-access.ts`) before reading or mutating
project-owned data, then ask the
[file policy](../server/domains/file-policy/.context/CONTEXT.md) for each
document they read or change: `requireFileGrant` before the read, then
`withEditGrants` around the write (both from `server/lib/file-access-http.ts`).
List routes drop the rows `listAccess` leaves out.
WorkOS AuthKit is the auth boundary; alternate auth adapter route code is not part of
Meridian Flow, and neither is an external package-execution provider: don't
port either in while filling route parity gaps.

## WorkOS auth boundary

Meridian uses WorkOS AuthKit for authentication. Domain logic works with
canonical internal `UserId` values from `public.users`; route and WebSocket
boundaries verify the sealed `wos-session` cookie and provision via
`UserRepository.ensureUser` on first login.

WorkOS user ID is the sole automatic account key. Email is mutable profile
data, not a merge key: if it is already attached to another WorkOS
principal, HTTP auth gates return structured `409 account_link_conflict` and no
account is provisioned or adopted.

Keep provider-specific auth details in `server/lib/auth.ts` and app-side AuthKit
helpers. Domain repositories should depend on user IDs and explicit access
checks, not on WorkOS client objects.

Development uses a WorkOS staging environment, currently shared with the
sibling voluma project. Startup guards (`server/lib/startup-guards.ts`) accept a
`sk_test_` API key only when `APP_ENV=staging`, and production rejects
placeholder credentials. `pnpm bootstrap` applies schema only; the dev user is
provisioned on first sign-in. With `DEV_AUTH_BYPASS=1` (local dev only) `resolveUser`
returns the dev user and startup skips WorkOS validation. The startup plugin's boot
failure stops the graph and exits a built server. Under `nitro dev` it stops the
graph but leaves the worker up, since Nitro would restart a crashing worker
without limit. Readiness stays false until the next reload.

## HTTP rate limits and health

Costly routes charge a per-account quota where they resolve the signed-in user:
`requireAppUser(event, "spend")` for turn sends and the billing routes that call Stripe, `"upload"` for uploads and
imports (`server/lib/rate-limit.ts` holds the numbers). Counters are in-process fixed
windows (one replica, no shared store); a request over quota is a 429 with `Retry-After`.
Public output comments and Play Sessions have client IP and token quotas. Only the private
deployed server trusts the client address set by locked ingress; local runs
use the socket peer. General per-address flood control belongs to Cloudflare. The WorkOS
callback belongs to the app (`api-route-ownership.ts`), so this server cannot limit it.

`/healthz` reports the release id and needs nothing else. `/readyz` answers 503 with a
reason code only (`app_init_failed`, `database_unavailable`) and logs the error as a
`routes.readyz` event.

## ThreadEventHub

In-process fan-out over a durable event journal. The orchestrator writes events
through it; WebSocket subscribers read from it.

- **Write path:** append a domain event and schedule a commit-aware invalidation.
  One per-thread drain reads committed journal rows after its cursor in sequence,
  projects AG-UI protocol events, assigns cursor sub-sequences, and fans out.
  Local post-commit callbacks and PostgreSQL notifications are both invalidations,
  never payload delivery.
- **Read path:** `catchup(threadId, afterSeq)` returns missed events;
  `subscribe(threadId, listener)` adds a live listener.
- **Catchup + subscribe:** live events that arrive during replay are buffered and
  merged so clients do not miss a gap.
- **Cold replay:** pages from journal zero through the captured committed head
  with a stateful projector, then sends only the client suffix. It is complete
  but O(history); there is no checkpoint or bounded-bootstrap contract.
- **Eviction:** per-thread hub state is removed after idle timeout.

Hot cache is process-local. Journal rows persist in Postgres.

## Event projection pipeline

```
OrchestratorEvent (domain)
    │
    ▼ domains/threads/domain/orchestrator-event-projector.ts
AGUIEvent (protocol)
    │
    ▼ ThreadEventHub assigns seq
SequencedEventInternal { seq: bigint, event: AGUIEvent }
    │
    ▼ ws-thread-handler.ts encodes to WS frames
WsServerMessage { type: "event", threadId, seq: string, event }
```

The projector is stateful: it tracks the current turn to pair stream deltas with
the correct run/message IDs.

Committed Work-context system turns also project a typed
`meridian.work_context.changed` custom event with authoritative thread, project,
and Work IDs. The underlying user-role system turn stays hidden from chat while
subscribed clients can converge their server projections through the ordinary
journal/AG-UI cursor path.

## WebSocket auth & resilience

Thread events (`/api/threads/ws`) and Loro rooms (`/ws/loro`) share hardening
primitives in `server/lib/`:

- **Upgrade-time auth** returns authenticated or deferred-close contexts. There
  is no in-band auth message.
- **Accept-then-close** avoids dev proxy crashes on non-101 upgrade responses.
- **Defensive send** wraps server-initiated sends so timer/listener send failures
  close and clean up peers instead of becoming uncaught background exceptions.

## Thread WS subscription flow

`createThreadWebSocketSession` in `ws-thread-handler.ts`:

1. Authenticated `open()` sends `{ type: "connected", userId, scope }`; deferred
   close emits an error frame and closes.
2. `subscribe {requestId, threadId, lastSeq?}` calls the thread/project access gate, then `hub.catchupAndSubscribe`.
3. Server sends `subscribed` with the `requestId`, `after`, catchup and state.
4. Live events flow as `{ type: "event", threadId, seq, event }`.
5. `unsubscribe` stops one; a reconnect sends one `subscribe` per thread.
6. Route heartbeat sends `ping`; clients reply `pong`. All sends use safe send.

## Model gateway deadlines

Each model attempt has a stall timer and an absolute ceiling, owned by
`@meridian-flow/runtime/gateway`; Flow's overrides are in the [gateway wiring context](../server/lib/gateway/.context/CONTEXT.md#retry-and-deadlines).

## Observability event sink

`server/lib/observability.ts` owns the process-scoped deferred sink used by startup, request observability, crash policy, and app composition. `server/lib/event-sink-factory.ts` keeps the upstream composition seam but only selects Meridian-local sinks: `EVENT_PROVIDER=local` writes structured JSON to stdout and mirrors to `LOG_DIR/YYYY-MM-DD.jsonl` when `LOG_DIR` is set, while `none`/`noop` returns the no-op sink. External provider policy is deliberately not wired into production composition yet; inject another `EventSink` later without changing route or domain code.

In dev, the repository `logs/` tree is generated observability output, not source input. `nitro.config.ts` excludes it through Rolldown's active `watch.exclude` seam so JSONL mirror writes cannot rebuild Nitro and orphan in-flight work. Keep the exclusion rooted at the repository log directory and on the Rolldown seam; Nitro's own watcher option is inert. The same `watch.exclude` also skips `**/node_modules/**`: a `pnpm install` in a sibling worktree hardlinks shared store files, and the resulting ctime change would otherwise rebuild Nitro mid-reply. The glob is computed here, independently of `tools/dev/lib/dev-env.ts`'s `resolveDevLogDir`: moving the dev log directory, or setting an absolute `LOG_DIR` under a watched tree, needs this exclusion to move in the same change.

Editing `nitro.config.ts` under a running `nitro dev` drops the server's listener: the process stays alive and every route answers 502 until `pnpm dev:restart`.

## Production build

`loro-crdt` is traced whole (`traceDeps: ["loro-crdt*"]` in `nitro.config.ts`): its Node build requires a
WASM snippet by a `String.raw` path the tracer cannot follow, so a file-by-file trace boots into
`Cannot find module './snippets/…/inline0.js'` (`pnpm smoke:prod-boot` catches it). That ships all five
builds, about 22 MB of `.output`, where the server loads only `nodejs/` (about 4 MB). A
`traceOpts.hooks.tracedFiles` hook that deletes the other builds' entries did not shrink the output on
nitro 3.0.261103-rc, so the 18 MB stays until nitro can narrow a package's trace.

## Route conventions

### Request IDs

Values backed by Postgres `uuid` columns use the request-ID grammar in
`packages/contracts/src/request-id.ts` (re-exported by `server/shared/uuid.ts`):
canonical 36-character hyphenated hexadecimal, any UUID
version/variant bits, case-insensitive on input and lowercase below the parsing
boundary. Reject braces, omitted hyphens, `urn:uuid:` prefixes, surrounding
whitespace, and non-hex input. Parsing is not generation policy: version and
variant nibbles are data Postgres already accepts, so a client-minted v7 or a
non-RFC variant must not fail the wire grammar. `parseRequestId` returns a
branded `ParsedRequestId` or `null`; `isUuid` delegates to it.

The primitive stays dependency-neutral because domain ports and adapters use the
same grammar; `server/lib/request-id.ts` wraps it with HTTP error mapping.
Malformed HTTP IDs become 400 responses before any repository call; thread
WebSocket messages deliberately report not-found.

### Route-core handlers

Heavier routes keep testable route-core functions in `server/lib/*-route.ts`.
The Nitro file under `server/routes/api/...` should authenticate, extract params
and body, delegate to the route-core, then serialize the response.

Route-core functions take a `Deps` interface and plain-data input. They should
not depend on Nitro event objects. This keeps owner gates, validation, and
model-request debug projection testable with Vitest without booting Nitro.

### Adding a command route

1. Add a file under `server/routes/api/` (Nitro file-based routing).
2. Authenticate with `requireAppUser(event)` from `server/lib/auth-gate.ts`. It answers 409
   `wrong_account` before anything runs when the request's `x-meridian-account` header names
   another account than the signed-in one (a request without the header is not checked). The
   app names it on every request it sends from a mounted account lifetime, so this is the one
   place a route is checked: a route that resolves the session some other way skips it.
3. Destructure needed services from the composed app aggregate.
4. Run the domain gate for the resource: project/thread/document access.
5. Call the domain API and return `@meridian/contracts/*` wire shapes only.

When validation or orchestration is more than a thin route wrapper, extract it
to `server/lib/*-route.ts` and unit-test that route-core directly.

## Testing strategy

- **`pnpm test` is deterministic** — unit tests and scripted port tests; DB tests remain opt-in.
  Thread repositories and runtime delivery are exercised against Postgres.
- **Database checks** run through root `pnpm test:db`, whose owned local
  database lifecycle is in `tools/dev/run-db-tests.ts`.
  `apps/server/vitest.db.config.ts` discovers all `**/*.db.test.ts` suites via
  glob. A real-Postgres suite with another suffix remains outside the gate until
  it is renamed. The combined `pnpm test:all` run includes this same DB project;
  do not duplicate its lifecycle.
- **Browser/runtime checks** should go through the app URL from `pnpm dev:urls`,
  not the server's own port, so tests exercise the app's same-origin proxy.

## Cross-module links

→ [../../app/.context/CONTEXT.md](../../app/.context/CONTEXT.md) — frontend state/transport seams
→ [`server/domains/`](../server/domains/) — one directory per domain; read a domain's `AGENTS.md` and `.context/`, where it has them, before changing it
