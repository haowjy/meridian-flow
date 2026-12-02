# @meridian/contracts — boundary contracts

Rules that span consumers and aren't apparent from one of them.

## Unions other code must follow

`ControlBody` and `PENDING_PLACEHOLDER_ROLES` (`src/threads/`) and the write-mode values
(`src/works/ai-write-mode.ts`) are mirrored by database partial indexes and checks (inbox
body and the `ai_write_mode` columns in `schema/agent-threads.ts` and `schema/content.ts`),
websocket and route schemas, and projections that pick kinds by name (runtime
`run-state.ts`, the app's `features/chat/thread-controls/thread-controls.ts`). Change them
together: a missing kind or mode fails its enqueue or drops the queued item.

Compilers, invocation patches and provider mappings project
`src/agents/execution-knobs.ts` and must not redeclare its value sets.

Every close pair a classifier uses lives in `WS_CLOSE`; transport-local lifecycle closes
stay with their emitting transport. On the Loro socket one connection carries several rooms, so a
refusal for one room is a `loro-protocol` frame, not a close: `LORO_JOIN_ERROR` at Join and
`LORO_ROOM_ERROR` after (`protocol/loro-ws.ts`).

## Boundary shape

- `Usage.inputTokens` includes the disjoint cache counters, so each gateway adapter
  normalizes provider output before `assertValidUsage`.
- An asset reference is the picture's stored `src`: `asset:<documentId>`, a document address, or
  empty while the upload is pending. Signed URLs are render-time details only, never stored.
- Blocks describe the writer transcript. Model-only document-text elisions belong in
  compaction metadata, never in transcript block lifecycle fields.
- Thread snapshots compose the canonical `threadSchema` and `turnSchema`. Identity lookups
  are explicit projections and cannot stand in for full DTO validation.

## Document names

`protocol/document-filename.ts` parses writer names. Identity parsing never depends on
storage kind, and storage suffix selection receives parsed parts explicitly. Move and copy
pass the source extension explicitly, never infer it from filetype.

## Addresses and owners

A tool path and a written href have different starting points. `parseToolAddress`
reads from the Space (with a manuscript fallback for an unqualified name).
`resolveHref` reads from its holder, except rooted paths: `/` means the Space,
`~/` means home, and `.meridian/` is also read from the Space root.
An href can climb across Space folders but cannot walk out of its mount.

- A wire address is a string. Parse it into an Address where its mount or path is
  needed. Print plain paths with `formatAddress`. The reader in `src/address.ts` still
  accepts legacy schemes in tool input and stored hrefs; do not print them.
- Storage adapters use `sourcePathOf` and `sourceAddress` to cross between mounts
  and source slugs. The slug is still part of the storage and internal tree API.
- A Work or chat handle names an owner without granting access. Href traversal
  never leaves a Scratch owner by using `..`. Flatten a `ContextOwner` to its id
  only at HTTP and storage edges.

## Stored links

Link identity is in the [Links KB page][links]. In the code:

- Build ref-bearing hrefs with `storedHref({ kind, uri }, suffix)`, not string concatenation:
  `#`, `?` and `%` in filenames are data. Addresses are decoded plain paths; stored `href`
  and `src` values are escaped and rooted (e.g. `/kb/Kael`, `/.meridian/unfiled/idea`,
  `~/notes`). A leading `/` names the active Space even from a home document.
- `document-ref.ts` preserves malformed present refs so they resolve as gone instead of
  falling back to the link's address.
- `resolveStoredLinkAddress` returns the target's `{ kind, uri, suffix }` once; hosts carry
  that value through lookup instead of parsing the href again.
- Href classification is shared: raw `%` is a literal manuscript path and protocol-relative
  `//host/x` is external. Callers do not reimplement relative resolution.

[links]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/links.md#stored-identity-and-spelling
