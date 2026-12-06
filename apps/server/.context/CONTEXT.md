# Server contracts

## Start here

- [authentication](../server/lib/auth-gate.ts)
- [route setup](../server/lib/app.ts)
- [composition root](../server/lib/compose.ts)
- [document sockets](../server/lib/loro-ws-handler.ts)
- [build and watch](../nitro.config.ts)

Bind production services in [`server/lib/compose.ts`](../server/lib/compose.ts); routes consume
`AppServices`, not listener starters or fixture handles. Startup rollback,
Nitro shutdown and process signals must release the same graph, including
listeners that finish starting after a sibling fails. Under `nitro dev` keep a
failed worker unready rather than crashing into Nitro's restart loop.

## WorkOS auth boundary

WorkOS is the auth boundary. Keep its client and session objects at the edge;
domain logic uses internal user IDs and explicit grants. The WorkOS ID is the
only automatic account key. Email is mutable profile data, never a merge key.
A built staging server accepts WorkOS test credentials; production does not.

Use `requireAppUser` on authenticated HTTP routes: it checks the app's expected
account before any work, so a request from a previous sign-in cannot act for a
new one. Project membership is not a file grant; ask
[file policy](../server/domains/file-policy/.context/CONTEXT.md) for each document.

## HTTP rate limits and health

Charge quota at the auth boundary on routes that spend or receive uploads.
The quotas are process-local; broad IP flood control is Cloudflare's job. The
deployed server is private and trusts the address set by locked ingress; local
runs use the socket peer. The WorkOS callback runs in the app, not this server.
Readiness may expose a reason code, not the underlying error.

## WebSocket transport

Authenticate on upgrade, not with an in-band message. Accept and then close an
unauthenticated socket because the dev proxy can crash on non-101 responses.
Timer and listener writes use the safe send seam; a failed send closes and
cleans up the peer. See the
[thread journal contract](../server/domains/threads/.context/CONTEXT.md#durable-state-and-event-spine)
for cursor and replay rules.

## Dev watch and production build

Keep the log directory and `**/node_modules/**` out of Rolldown's
`watch.exclude`. Nitro's watcher option does not cover this rebuild path.
Mirrored JSONL writes and inode changes from sibling worktree installs can
otherwise interrupt live replies. Move the exclusion if the dev log root moves.
After editing [`nitro.config.ts`](../nitro.config.ts) under `nitro dev`, restart the stack; the dev
process can stay up while its listener disappears.

The server runs on Bun (Nitro's `bun` preset). Bun.serve closes a connection
after 10 quiet seconds even mid-response, so [`server.ts`](../server.ts) turns the
idle timeout off for the built server and the dev worker, and the Nitro patch does
the same for the `nitro dev` listener. Without both, the debug SSE stream (25 s
heartbeat) and any handler quiet for 10 s get cut. The server then never closes a
quiet connection itself: in production its only peer is the Caddy ingress, which
drops idle upstream connections after two minutes. Don't expose the server to
clients without a proxy in front.

Trace the whole `loro-crdt` package: the Node build uses a dynamic path for a
WASM snippet that the tracer cannot follow. Until the tracer can narrow this
safely, the extra builds are cheaper than a broken production boot.

## Route conventions

UUID parsing accepts any version and variant PostgreSQL accepts. Stricter
generation rules do not apply to wire IDs. Reject malformed IDs before a
repository call; the thread socket conceals them as not-found.

When a route needs substantial validation or orchestration, keep its route
core in `server/lib/*-route.ts`, with plain-data input and explicit dependencies
so it can run without Nitro. Composer setup is a writer preference, not a
chat default; handoff and spawn must not read or change it.

Pass owner keys to the
[transaction runner](../server/shared/.context/write-keys.md) before other locks.

For DB tests use the [isolation policy](../server/test-support/AGENTS.md).
Browser checks go through the app URL, not the server port, so they exercise
the same-origin proxy.
