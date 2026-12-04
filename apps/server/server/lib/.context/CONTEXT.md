# lib — composition root and route-adjacent infrastructure

`lib/` wires domain ports into Nitro, owns auth and route/WS adapters, and
provides no domain implementation. Concrete adapters are chosen in `compose.ts`;
`domains/` must not import back into `lib/`.

## Composition

`app.ts` owns the server or Nitro worker singleton and binds the event sink and database.
`createProductionApp` in `compose.ts` builds the adapters and services together.
Routes get `AppServices`; only process startup needs the listener starters, and
only DB fixtures need the raw claim, link-ahead registry and subagent seed.
A unit test builds just the in-memory adapters it reads. Adapter choice,
provider configuration and disabled behavior stay at this boundary.

The live thread hub is in memory even though journal rows are durable. A Nitro
dev reload stops the old worker and builds a new graph. The Loro route uses the
gateway from its authenticated app.

At shutdown the gateway closes sockets and waits for tree admissions and
catch-up already in flight. Then collab saves and closes the document rooms.
MCP, scripts, derivations and runtime work stop alongside that chain. The app
disposes presence and agent carets after runtime work drains; PostgreSQL stays
available until the app, listeners and scheduler finish. The process reports
failure if cleanup fails or misses its deadline.

The Nitro package patch lets dev worker shutdown call the runtime `close` hook
without waiting for open WebSockets: the hook itself closes them. The host gives
the hook time to reach Meridian's 12-second deadline before forcing the worker out.
Remove the patch when Nitro closes workers in that order and allows the full drain.

The service graph includes runtime Gateway/orchestrator/runner/claim/tools,
thread repositories/journal/hub/runtime, collab document sync, context ports,
projects/works, billing ledger, immutable Agent revisions and skill installs,
preferences/account settings, observability sink/query, object storage,
interrupts, and model-request debug. Every slot is explicit; no domain falls
back to a process global.

Run preparation uses one composed session registry for writer and child runs.
Child invocation closes over the composed runtime; no second event driver or
bindable proxy exists. Detached work uses the shared tracker.

## Auth, ownership, and tools

`auth-gate.ts` composes WorkOS session validation, user provisioning, and app
services. Route code authenticates first, then uses domain-owned
`requireSpaceRole`/`requireThreadOwner`; document routes and Loro rooms ask
file-policy for the per-resource grant. `lib` adapts these contracts but does
not own authorization. Room access changes for a member use the Space and
account together as the revocation key. Catalog hints for a private chat
reach only its creator.

Runtime tool definitions and policy live in `domains/runtime`; `lib/model-tools`
binds context, collab, file-policy, and thread services. Document writes pass
through file grants and `@meridian/agent-edit`; URI parsing and document-row
creation remain server-side. The tree commands (`tree-commands.ts`, `tree-inverse.ts`)
run one command per call on the context port's `treeCommand`, resolve paths through
the names the chat was shown (`shown-paths.ts`), and keep a receipt in collab's tree
history (`tree_edit_receipts`) in the call's own transaction. Tool handlers return the typed agent-edit result,
and model renderers never replace the persisted typed result. Context-backed
handlers resolve one unified `ContextPort` per call. Put model-facing error
text beside the check that detects the failure. [File access](../model-tools/file-access.ts)
and [context errors](../model-tools/tool-context.ts) render the facts shared
across tools. Domain failures can supply their own facts; the host keeps them.
Name the next step when it helps; otherwise report `<operation> failed (<reason>)`.
Switching into a deleted Work is refused, with the time left to restore it when
known. Update, archive and unarchive leave a deleted Work unchanged; the routes
and the model tool share the settlement, which the tool reports as `closed: "deleted"`.
When a rebind fails, the host distinguishes the chat's current Work from the
requested target without guessing which Work to try next.
Ordinary writes that arrive after a Work closes stay in that Work or its draft;
they are not permission denials. The app renders localized writer copy from
the structured result, not from the model's transcript text.

`read` on a binary file (`model-tools/binary-read.ts`) decides once, at the call, what the
model is given, and the typed result's `file.given` says which: an image, or a PDF the thread's
model takes (`placeMedia`, with the model on `ToolHandlerContext.model`), as a media part
(`renderReadResult` in `core-tools.ts` adds it after the text); a PDF the model can't take, or an
EPUB, as its extracted Markdown (`given: "text"`); any other file as a description. Extracted text
is read through agent-edit's `readStaticMarkdown`: the same selectors as documents, with block ids
by position so hashes stay the same between reads. It returns the source Markdown rather than
serializing it into Flow's document dialect. So outline,
`#heading` sections, `in` ranges and `around` searches all work on it; nothing is recorded as seen
and nothing can be written. A
read returns what was asked, however long the text is. A
hostile file is an error result; reference snapshots of binary files still get the binary refusal.

## HTTP and WebSocket seams

Routes are thin entry points. Reusable route behavior belongs in testable
`lib/` helpers, and Nitro route tests stay under `lib/routes/` rather than the
production route tree. A normal request is:

```text
Nitro route → requireAppUser → domain ownership gate → file grant → domain port
```

WS upgrades use accept-then-close for rejected connections because the local
Nitro/httpxy path cannot safely return a non-101 upgrade response. Every
classifier-referenced Meridian close pair is registered in `WS_CLOSE`;
transport-local lifecycle closes remain with their transport.

The thread-events WS owns authenticated subscribe, ordered catchup/live
handoff, and cleanup. Every client message but `pong` carries a `requestId`, and
`subscribed`, `gap` and `error` echo it (`subscribed` also states `after`, the
cursor the lease starts above). An omitted cursor resolves to the journal head
after authorization; explicit zero still requests history. Request IDs are 1–64
characters; a message that fails to parse has none to echo.
Messages for different threads proceed concurrently (there is no `resume`). One
per-thread slot admits the newest subscribe by arrival order; a failed replacement
leaves the active lease intact. A failed read after the lease is acquired disposes
it and answers `internal` with `retryable: true`; `not_found`, `bad_request` and
auth stay non-retryable. Pending callbacks
wait until catchup succeeds and are flushed above the delivered watermark;
unsubscribe, replacement, close, and send failure invalidate stale work.
Project hint subscriptions (`catalog.subscribe`) also claim a request slot before reading project ownership.
Close, unsubscribe and a newer request invalidate pending acquisition; only the
current slot can install a listener after that read.
Journal sequence values become strings at the HTTP/WS boundary.

The room socket's route (`routes/ws/loro.ts`) sends each socket a `LORO_PING` text frame every
30 s, so a client can tell a dead connection from a quiet one (`core/transport/.context/CONTEXT.md`,
Liveness). The Loro room handler (`loro-ws-handler.ts`) asks file-policy for `edit`, then `read`, at a
room's Join. A batch takes no grant of its own: it is imported as sent and acked. A refusal is a
`JoinError` with the contract's app code, and an access change that reaches a key the room is
registered under ends the room (`RoomError` `access-changed`), so the client joins again.
`permission-denied` is final on the client, so it answers only "exists and isn't yours": a
Live placement not yet created or list owner not yet committed answers `document-unknown`,
which the client retries. A draft-only document's fork can join through draft access while
Live is still unknown. Scratch may join before either the Work or the root chat exists.
The Join's `auth` (`encodeLoroJoinAuth`) also names the account the client means; one that isn't the
socket's session's is refused `account-changed` before any access check, since the cookie is the
browser's and a tab may hold another account's words. The thread socket names the account in
its URL (`?account=`), and `resolveWsUpgradeAuth` closes a mismatch 4409 `account-changed`, a
terminal close; a socket without it is not checked. The client's schema version rides in the
Join's `auth` too; schema comparison
belongs to [collab](../../domains/collab/.context/document-authority-and-schema.md#schema-admission).

## Route-specific contracts

Writer Work rebinds append a durable `work_switched` Notice in the binding
transaction. The hidden system update is appended after the next writer message
and makes the new Work context authoritative on later requests; choosing the
previous Work is an ordinary reverse rebind.

A Copy request (`/context/copy`, not per scheme) carries ordered sources, each with the
identity it expects and an optional read view, plus one destination. A root or folder
destination can name missing folders beneath it in `createFolders`; Copy creates them in the
same write as the files. `lib/context-copy-route.ts` resolves the locators, requires read on every source root and edit on the destination (a
folder-identity destination is rechecked under the command's locks), and hands the port
canonical addresses; `domains/context/copy/` owns everything that writes. Like move, the route
runs inside `withDurableIntentInterruptBoundary`, because a client must tell a
deterministic refusal from the typed envelope.

The viewer read (`lib/context-read-route.ts`, `GET /documents/:documentId/read`) takes an id and
nothing else. It checks, in order: the project is the user's, `availability.held` finds the row in
this project (any owner; hidden and deleted rows are absent; a User-area file reads from any of
the user's projects), and the user holds a read grant on the row `held` names, which follows a
join's forward. It answers from that row (`fileRefOfVisible`, the mapping `ContextFS.stat`
shares), so it never resolves a path and never sees a draft.

A move inside one list, and every rename, delete and create in it, is a record the browser
writes in the tree's room (`loro-tree-rooms.ts`, on `/ws/loro`); no route takes those, and nothing moves between
a project's files and the account's: between the two the action is Copy. Owner resolution and the edit recheck are
`context-locator.ts`'s `resolveLocator` and `canCommandContextUri`, shared with Copy, and the
destination parsers are in `context-destination.ts`.

Move and Copy run inside `withDurableIntentInterruptBoundary` (`shared/interrupt-boundary.ts`),
which turns any bare Nitro `HTTPError` 4xx (one thrown without the envelope, such as a parse or
ownership `createError`) into a typed, non-retryable envelope with the same status, message and
`data`. It leaves 401, 408 and 429 bare, so a client retries them. A request parser must refuse
a malformed identifier itself: a non-UUID Work id, No Work's id as a Scratch owner, or a chat
owner on a scheme that has none is a 400 (`parseWorkId`, `parseDestinationParent`), because a value
that reaches the domain or the database fails as an untyped 500.

Domain failures go through `contextErrorToHttp`, which types every code;
`io_error` is retryable. The boundary stays per route rather
than in the global error handler: typing every error there would make a 401
final, and app code on other routes branches on the untyped `HttpResponseError`. A move or delete is requested by entry id; a conflict goes straight through
`contextErrorToHttp`. An upload is deleted through the tree like a document. If immutable destination
Work/lineage authority retired before intake, the identity move remains
`destination_missing` even if a folder later relocates. The model moves a document through the port with its typed destination; `./mf` has no
move command.

## Dependency direction

```text
lib/* → domains/*, contracts, database, provider/auth/Nitro libraries
      domains/* → (never lib/*)
```
