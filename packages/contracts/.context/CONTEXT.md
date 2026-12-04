# @meridian/contracts — boundary contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [mount addresses](../src/address.ts)
- [stored refs](../src/document-ref.ts)
- [press wire](../src/drafts/press.ts)
- [write modes](../src/works/ai-write-mode.ts)
- [room wire](../src/protocol/loro-ws.ts)
- [prose names](../src/protocol/document-filename.ts)

Rules that span consumers and aren't apparent from one of them.

## Unions other code must follow

`ControlBody` and `PENDING_PLACEHOLDER_ROLES` ([`src/threads/`](../src/threads)) and the write-mode values
([`src/works/ai-write-mode.ts`](../src/works/ai-write-mode.ts)) are mirrored by database partial indexes and checks (inbox
body and the `ai_write_mode` columns in [`schema/agent-threads.ts`](../../database/src/schema/agent-threads.ts) and [`schema/content.ts`](../../database/src/schema/content.ts)),
websocket and route schemas, and projections that pick kinds by name (runtime
[`run-state.ts`](../../../apps/server/server/domains/runtime/loop/run-state.ts), the app's [`features/chat/thread-controls/thread-controls.ts`](../../../apps/app/src/features/chat/thread-controls/thread-controls.ts)). Change them
together: a missing kind or mode fails its enqueue or drops the queued item.

Compilers, invocation patches and provider mappings project
[`src/agents/execution-knobs.ts`](../src/agents/execution-knobs.ts) and must not redeclare its value sets.

Every close pair a classifier uses lives in `WS_CLOSE`; transport-local lifecycle closes
stay with their emitting transport. On the Loro socket one connection carries several rooms, so a
refusal for one room is a `loro-protocol` frame, not a close: `LORO_JOIN_ERROR` at Join and
`LORO_ROOM_ERROR` after ([`protocol/loro-ws.ts`](../src/protocol/loro-ws.ts)).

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
- The thread contract owns the Work binding carried by a prompt bake: it records
  Work and draft identity, not how to look them up or change them.
- Thread snapshots compose the canonical `threadSchema` and `turnSchema`. Identity lookups
  are explicit projections and cannot stand in for full DTO validation.

## Document names

[`protocol/document-filename.ts`](../src/protocol/document-filename.ts) parses writer names. Identity parsing never depends on
storage kind, and storage suffix selection receives parsed parts explicitly. Move and copy
pass the source extension explicitly, never infer it from filetype.

## Addresses and owners

A bare tool path starts at the Space root.
A written href starts at its holder. A leading `/` starts at Home for a Home holder and
at the Space otherwise. From Home, use `./` or `../` for a relative href; a bare href is
contextual to the active Space. `~/` names the account root, not a writing Space.

- A wire address is a string. Parse it into an Address where its mount or path is
  needed. Print plain paths with `formatAddress`. The reader in [`src/address.ts`](../src/address.ts) still
  accepts legacy schemes in tool input and stored hrefs; do not print them.
- Storage adapters use `sourcePathOf` and `sourceAddress` to carry the mount kind and
  the path relative to its list root. A Space folder name is never a mount kind.
- A Work or chat handle names an owner without granting access. Href traversal
  never leaves a Scratch owner by using `..`. Flatten a `ContextOwner` to its id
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


`~/spaces/<alias>/path` names a mounted Space in tool paths and hrefs.
`~/spaces` lists mounts. A `~/spaces/me/` link resolves to the reader's Personal
Space, not the author's. In a mounted document, a root link like `/notes.md`
starts at that mount's root. Use `/./notes.md` to address the viewing Space;
legacy `/spaces/<alias>/` still names a mount.
Use `/./spaces/` for a rooted literal folder named `spaces/`. Parsing grants no access.
