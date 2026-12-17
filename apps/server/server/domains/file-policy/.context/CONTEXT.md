# File access

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [access rules](../domain/policy.ts)
- [policy facts](../adapters/drizzle-file-facts.ts)
- [Space visibility](../../../shared/space-visibility.ts)
- [write admission](../edit-admission.ts)
- [bound edit grants](../edit-confirmation.ts)

Routes, tools and rooms use this domain for grants; project membership is
not enough. The [file policy] and [agent permission] define who can read and
write. Keep denial copy at the caller, not in the grant: `authorize` returns
stable codes because routes, rooms and model tools translate the same denial
differently (for example, routes answer not found so existence doesn't leak,
while agents get `permission_denied` with a reason).

A closed Work or frozen chat changes room admission, not the file grant.
An arrived write still needs the person's grant, the Agent chain and the
destination's AI access. Owner fate is read under the project key so an
arrived draft write cannot silently land in Live; Scratch remains writable
for admitted model commands.

Scratch tree and text rooms listen by lineage; every draft room listens by
draft and its Work. The `works`, `threads`, and `drafts` triggers notify after commit even if
the write bypasses the application. Notifications carry keys, not
reasons: the gateway rechecks current admission, re-registers the room's keys
when its dependency set changes without changing permission or read-only reason,
and leaves an unchanged room open. Rejoin reads the current read-only reason.

## AI access

Read folder AI settings from Live: otherwise a draft move could escape a
denied folder. Production doesn't supply per-folder settings. Before adding
them, teach create placement to ask per path and resolve a setting change
between authorization and confirmation. `Principal.agent` carries `writeTarget`
(from the turn's pinned `draftId`, or `null` for Auto-apply), `askDraft` (the
pinned Work's lowest living draft, if any), and `askWork` (the pinned named
Work, or `null` in No Work). On `allow`,
writes go to `writeTarget` (Live when `null`). On `ask`, reads use
`writeTarget ?? askDraft ?? Live` (never creating a draft on read), and writes
use `writeTarget ?? askDraft` — `fileAccess.authorize` lazily creates Draft 1
under the project write key via `ensureAskDraft` when `askWork` is set and no
draft exists yet, so every write path (document tools, tree commands, mini-bash,
`inContainer`) lands in the draft rather than Live; in No Work or on a
mount that cannot hold a draft, `ask` denies rather than landing in Live.

Live ancestry decides whether a Space file is inside `.mars/`; a draft move
cannot change its write target. A document operation gets its destination from the decision or grant, never
by reading live `threads.draft_id`. Once the destination is a draft, no fallback to
Live: absence in that draft matters. Choose the placement of each move from the
source and the path it lands at, not the containing folder: a source named
`.mars` moved into `/` lands in Live even in an array of ordinary draft moves.
A move across places copies, leaving the source's placement and owner unchanged.
A proposed move between Scratch and Space changes folder ancestry but not the
content's source and owner until Apply. A reader of a fork needs grants to the
draft's origin and its document.

A through-mount read needs access in both Spaces; its edit cap applies to the
writer and the model. Review may still show pending changes through a
read-only mount, but detaching hides them. Confirm under both Space keys
against the same mount identity, not just the same alias.

## Write seams

Take the owner keys before confirming facts and the Agent chain for the
bound destination. Do not reuse a preflight grant across a switch or move.
A new agent write enters through `modelEdits().write` or a container grant.
Trash allows lifecycle commands where normal read and edit grants don't;
the internal restore target isn't a model tool or a bypass for move.

A concurrent path must not hold a pooled connection while acquiring another.
Measure statement count and peak connection use before narrowing confirmation
or introducing a cache; it must not hide Work or draft-view changes.

[file policy]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/access.md
[agent permission]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/access.md#agent-permission-is-separate-from-tools
