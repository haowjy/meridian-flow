# @meridian/contracts — boundary contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [mount addresses](../src/address.ts)
- [stored refs](../src/document-ref.ts)
- [press wire](../src/drafts/press.ts)
- [write targets](../src/works/write-target.ts)
- [room wire](../src/protocol/loro-ws.ts)
- [file kind](../src/protocol/file-kind.ts)
- [prose names](../src/protocol/document-filename.ts)

Rules that span consumers and aren't apparent from one of them.

## Unions other code must follow

`ControlBody` and `PENDING_PLACEHOLDER_ROLES` ([`src/threads/`](../src/threads)) are mirrored by database partial indexes and checks (inbox
body in [`schema/agent-threads.ts`](../../database/src/schema/agent-threads.ts)),
websocket and route schemas, and projections that pick kinds by name (runtime
[`run-state.ts`](../../../apps/server/server/domains/runtime/loop/lifecycle/run-state.ts), the app's [`features/chat/thread-controls/thread-controls.ts`](../../../apps/app/src/features/chat/thread-controls/thread-controls.ts)). Change them
together: a missing kind fails its enqueue or drops the queued item.

Compilers, invocation patches and provider mappings project
[`src/agents/execution-knobs.ts`](../src/agents/execution-knobs.ts) and must not redeclare its value sets.

Every close pair a classifier uses lives in `WS_CLOSE`; transport-local lifecycle closes
stay with their emitting transport. On the multi-room Loro socket, refuse one room with a
frame ([`protocol/loro-ws.ts`](../src/protocol/loro-ws.ts)), never by closing the connection.

## Boundary shape

`ProjectListItem.role` describes the signed-in caller, not the project owner.
Space invitation summaries never include the token or its hash. Chat visibility
does not confer permission to run the chat.

- `Usage.inputTokens` includes the disjoint cache counters, so each gateway adapter
  normalizes provider output before `assertValidUsage`.
- An asset reference is the picture's stored `src`: `asset:<documentId>`, a document address, or
  empty while the upload is pending. Signed URLs are render-time details only, never stored.
- Blocks describe the writer transcript. Model-only document-text elisions belong in
  compaction metadata, never in transcript block lifecycle fields.
- An identity projection never stands in for full DTO validation.

## Document names and file kinds

[`protocol/file-kind.ts`](../src/protocol/file-kind.ts) is the one rule that classifies a new
file as prose, text, or stored from its address, arrival (`typed`, `upload`, `program`), bytes,
and sniffed MIME type. [`protocol/document-filename.ts`](../src/protocol/document-filename.ts)
parses writer names. Callers with an existing node read its stored `filetype` rather than
guessing from the path. Identity parsing never depends on storage kind, and storage suffix
selection receives parsed parts explicitly. Move and copy pass the source extension explicitly,
never infer it from filetype.

With bytes, the bytes decide: bytes that aren't text, or a sniffed signature (a real `%PDF`),
make a stored file, and a program's text must be UTF-8 to round-trip byte for byte. A declared
MIME type never beats a registered extension. Pass `sizeBytes` when `bytes` is only a head, so a
character cut at its end still reads as text. The location rule (root `AGENTS.md`, home config,
`.mars/`) runs before the size fence, and a stored-file extension under `.mars/` stays stored.

## Addresses and owners

Writer-facing address grammar is in [Document Addresses](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/addresses.md). Rules for code:

- A wire address is a string. Parse it into an Address where its mount or path is
  needed and print plain paths with `formatAddress`. The reader in [`src/address.ts`](../src/address.ts) still
  accepts legacy schemes and `/spaces/<alias>/` in tool input and stored hrefs; do not print them.
- Inside a mounted document, `/./notes.md` addresses the viewing Space and `/./spaces/`
  addresses a rooted literal folder named `spaces/`.
- Storage adapters use `sourcePathOf` and `sourceAddress` to carry the mount kind and
  the path relative to its list root. A Space folder name is never a mount kind.
- Parsing grants no access, and a Work or chat handle names an owner without granting access.
  Href traversal never leaves a Scratch owner by using `..`. Flatten a `ContextOwner` to its id
  only at HTTP and storage edges.

## Stored links

Link identity is in the [Links KB page][links]. In the code:

- Build ref-bearing hrefs with `storedHref({ kind, uri }, suffix)`, not string concatenation:
  `#`, `?` and `%` in filenames are data. Addresses are decoded plain paths; stored `href`
  and `src` values are escaped and rooted (e.g. `/kb/Kael`, `/.meridian/unfiled/idea`,
  `~/spaces/me/notes`).
- [`document-ref.ts`](../src/document-ref.ts) preserves malformed present refs so they resolve as gone instead of
  falling back to the link's address.
- A catalog that supports document succession answers a missing or deleted
  identity with a successor ID, `null` for no successor, or `undefined` to ask
  the server. The original live identity wins; never use path history to
  change the target's identity.
- `resolveStoredLinkAddress` returns the target's `{ kind, uri, suffix }` once; hosts carry
  that value through lookup instead of parsing the href again.
- Href classification is shared: raw `%` is a literal manuscript path and protocol-relative
  `//host/x` is external. Callers do not reimplement relative resolution.

[links]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/links.md#stored-identity-and-spelling
