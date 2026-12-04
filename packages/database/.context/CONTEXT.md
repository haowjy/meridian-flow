# @meridian/database — Postgres contract

This page covers the database contracts that cross the schema, migration
runner, and server adapters. Generated schema and SQL are authoritative for
field shape; keep this page for invariants and migration safety.

## Baseline inputs

Before the first deploy with retained data, `db:generate` creates one baseline.
The generator combines extension setup, Drizzle's schema DDL, `src/functions/*.sql`
and `src/schema/sql/baseline.sql`, in that order. The last file owns the triggers,
deferrable foreign keys and storage settings Drizzle cannot express. There is no
separate function-sync path: the SQL hash covers all of them.

The runner snapshots the baseline before waiting on its session advisory lock,
then checks the installed history under the lock. A matching baseline is a no-op.
A different installed hash or multiple ledger rows stop the runner by default.
Dev startup checks the same identity and tells developers to reset their own
database.

The deploy command can replace mismatched history only with `APP_ENV=staging`
and `DB_RESET_ON_BASELINE_CHANGE=1`. It uses the same schema reset as
`pnpm db:reset`, then applies the baseline and records its ledger row, all in
one transaction under the advisory lock. Files for wiped rows stay on `/data`.
Remove this path when add-only migrations start. Production never resets
automatically.

Generated metadata uses a fixed timestamp and snapshot UUID so schema-equivalent
branches regenerate byte-identical output. Resolve schema conflicts first and
regenerate the three migration artifacts; never merge their SQL by hand.

## Schema contracts

A document's removal is not a column on `documents`: the project tree's trash record holds it
(`tree_nodes.trash_record`, `trashed_at` and `trashed_by`, kept in shape by `tree_nodes_trash_shape`
and `tree_nodes_trashed_by_shape`). `content_purged_at` marks a document whose bytes and content
history have been released after the retention window; its row, placement and trash record remain.
A draft has no status: it is
deleted with its Work, or by `Delete draft` (`deleted_at`, purged 30 days later), never closed.

A `drafts` row is one draft. A Work owns several (`drafts.work_id`, cascade), one of them
`is_default`, minted with the Work (`mint_work_default_draft` for a raw insert); a No Work
lineage's draft has no `work_id` and is minted with its root chat (`mint_named_draft`). Every
root chat names its draft in `threads.draft_id`. `works` has no draft column, so the two tables
have no reference cycle.
`drafts.pending_document_count` and `pending_folder_count` are its own counts;
`works` carries the sums over its drafts.
A draft is its tree records and its fork rooms, one per document it changed (`document_forks`,
with the rows under `fork:<draft>:<document>` in `document_snapshots`). `commands` holds one row
per command sent as a request, of any kind (documents, Work, project), inserted first in the
effect transaction with its final outcome. Only the account is a foreign key: the row outlives
its project and chat, so a resend of a create cannot create twice. `kind` has no CHECK: kinds are
server literals (`COMMAND_KINDS`), and the resolve route checks the one a client names, so a new kind
changes no schema.

`document_snapshots` holds every room's text: a row is one doc of one room (`room_key`,
`doc_key`), so a save writes only the docs that changed. Rows have no foreign key, so a document's
text can exist before its `documents` row (an import); the `*_delete_room_snapshots` triggers
delete a room's rows with its document, fork, project or account. `document_forks` names a
draft's fork of a document: whether it differs from Live (`pending`), its change count and whether
the writer typed in it (`writer_wrote`), all set by each
save of the fork's room, so the Changes list and the counts read rows and load no room.

A stored object (`documents.storage_url`) requires a MIME type. Text documents
need neither column; purge clears both. Export chooses the output format rather
than treating a missing stored MIME type as an imported binary's type.

`document_successions` records a copied document's identity after Extract to Space.
It is separate from `document_previous_locations`, which records where the same
document used to sit. Only the live tree decides whether a succession applies:
restoring the old document makes its identity win again. A hard delete of either
document removes the row; Trash does not change it.

Drizzle timestamp helpers use JS `Date` mode. The small set of string-mode
columns is deliberate; do not extend it casually. Never bind a JS `Date` inside
a raw `sql` fragment: use a typed comparator or an explicit timestamptz cast.

Thread rollups are written by TypeScript repositories and the read-model
projector, never triggers. The thread activity projection
(`last_activity_at`, `conversational_leaf_turn_id`) is the deliberate
trigger-owned exception, because any future writer that moves
`active_leaf_turn_id` must not be able to leave it stale. JSON CHECKs use
`IS TRUE` so absent and JSON-null values do not pass by SQL's three-valued
logic. `turns.origin` has no column default: every insert states it.

`thread_execution_reports` holds one immutable terminal result per admitted
child execution, not a latest-result slot. A composite child-thread/turn FK
keeps a report on its own thread's turn; caller references use `SET NULL` so
deleting an invocation never erases the child's output. Payload presence is
preserved (`NULL` differs from JSON `null`): read `payload::text` and parse it
once, since the driver-decoded JSONB string plus Drizzle's second parse turns
JSON-looking scalar strings into other values.

Undo records an inverse as a new edit rather than rewriting history. Immutable
`document_edits` and `document_edit_parts` retain the original edit, its author
and the inverse needed to take it back. A part's `origin` is the room it merged into: `{ kind:
"live" }` or `{ kind: "fork", draftId }`. Imports from a fork annotate their Live parts
with the draft id; they still name the Live room.

Works retire by archive or by soft delete with a 30-day restore window; the
hourly purge job disposes of expired Works. `deleted_by_work_id` markers on
owned rows identify exactly what a restore revives; their FKs are `ON DELETE
SET NULL` so a stale marker never deletes, and purge deletes marked rows
explicitly. Drafts carry no marker: soft delete leaves them alone and
purge disposes of them. Each project has a locked Work row for the UI's
“None” selection; it cannot be archived or deleted.

`tree_lists` owns list identity. A project or account has a `tree_list_id` minted with
its owner, and the create triggers insert the matching list row. Work and lineage
Scratch instead get rows on demand. Exactly one of `project_id`, `user_id`, `work_id`
and `root_thread_id` is set. Lineage lists have no thread foreign key. The snapshot
is stored at `tree:<list id>` and deleted with the list. Chat attachments have a
`documents` row and a finalized intake, but no list or tree node.
`agent_edit_wid_counters` mints the model's `e<N>` write handles: one counter per document (or tree
node) and chat, keyed `(document_id, thread_id)`, bumped in the write's transaction and shared by
the document's text writes and its tree changes so Undo, Redo and `revert` order both by it.
`tree_node_ids` holds the claim on every node id any list has made: its primary key is the
claim, taken by one insert in the admitting transaction, and `tree_nodes` / `draft_tree_nodes`
reference `(id, list_id)` in it, so a row cannot be written for another list's id. They are the
project tree's rows, written only by the tree list store (domains/context). A Live room's rows
are deleted only by a purge. Schema versions are packed only inside Drizzle adapters and must use
the shared packer (no second literal); a `COLLAB_SCHEMA_VERSION` bump updates the `documents.schema_version` default and regenerates
the baseline.

`observation_frontiers` and `thread_shown_links` are collab's tables (what the model was shown
of documents). A frontier is keyed by the transcript block that showed the model a document
(`source_block_id`, no foreign key, so a fork finds inherited rows by block id with nothing
copied and a row left behind by a crash is never read). Its `project_id` cascades with the
project, and its plain `thread_id` is what `forgetThreads` deletes by when a thread is deleted;
`thread_shown_links` has the same two columns. The model's frontier for a room is the row with
the greatest `recorded_seq` among the block ids a lookup names, read through the
`(room_key, recorded_seq DESC)` index
([runtime document text](../../../apps/server/server/domains/runtime/.context/document-text.md#observation-frontiers)).

`mcp_connections` holds a writer's connections at one level (the account, or one project) with a
settings version that a status is learned under, selected names that outlive any one pin, and
`pin_pending` to record that the selection still needs a listing under the current settings.
`mcp_pins` is insert-only like `prompt_bakes`
(a re-pin is a new row, and only a connection's delete removes one); `mcp_connection_tokens` holds
AES-256-GCM ciphertext. [The mcp domain](../../../apps/server/server/domains/mcp/.context/CONTEXT.md)
owns their rules.

Billing stores Stripe customer identity on `users.stripe_customer_id`; credit
lots represent grants and purchases. The partial free-tier uniqueness guard
prevents duplicate grants. The unique `credit_lots.stripe_grant_id` identifies
Stripe lots by Checkout session or invoice line. `credit_refunds` stores the
matching grant ID and the forward-only status of each refund independently of
lot creation. `ended_stripe_subscriptions` holds end times, not live subscription
state. The [billing domain](../../../apps/server/server/domains/billing/.context/CONTEXT.md)
owns how those records change spendable credit.

## Boundaries and tests

This package exposes no ambient transaction context. Server adapters join the
server-owned transaction store; a fresh `db.transaction()` is an independent
scope.

Focused database resets derive the complete FK closure from `pg_catalog`, lock it
in deterministic order, and delete child-first in one transaction. History
sequence assertions and membership assertions have different ordering
semantics; raw SELECT order is never a lifecycle contract.

DB tests seed `public.users` only through the shared fixture helper
(`src/__test-support__/db-fixtures.ts`), which gives each suite its own
`fixture+<suite>@test.invalid` email. A test that seeded the dev auth
bypass email (`<DEV_AUTH_USER_ID>@example.com`) would overwrite the dev user's row.

Prompt bakes are insert-only and their pointers are write-once; a rebake inserts
a new row (only the runtime's `beginPromptEpoch` does, for compaction), and a
thread is never repointed to change what its requests send. Pending
placeholder predicates derive from the contracts role set, so adding a role also
requires regenerating the partial index. Agent source and definition revisions
are immutable and held by restricted-deletion FKs, so hiding a catalog entry
preserves bound content and account deletion cascades catalog entries and
threads, not source rows. Catalog selection and the one-per-thread binding use
compare-and-set and join the ambient transaction; idempotent binding compares
revision and configuration and changes neither. The binding's configuration
holds the resolved model, skill-content identities, and named-target revisions;
execution identity comes from the thread binding. A level's file shadows the same name from a lower
level; nothing narrower excludes a catalog entry.

## Tree placement

Each Space, account, Work Scratch and lineage Scratch has its own `tree_lists` identity.
Nodes and previous locations use `list_id` to put a path inside that list. A null parent is
the list root; a non-null live parent belongs to the same list. A waiting link is keyed by
owner, mount and path, so paths such as `kb/note` are not coupled to a precreated folder.

## Space membership

The project insert trigger creates the owner membership atomically, including for
fixtures. The partial unique index allows only one owner per Space. Transfer
changes both membership rows and the project owner pointer in one transaction.
`projects_user_personal` permits one active Personal Space per account; this is a
normal project and tree list, not a second account list.

Apply, Discard and reply Undo use the per-room `document_edit_parts` ledger.
A turn's `reply_undo_command_id` references the command the card can Redo;
purging the command clears the pointer. The pointer stores no edit data.
