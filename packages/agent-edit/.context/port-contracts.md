# Port contracts

Each port's shape and method comments are in `src/ports/`. These are what a host
must do that the types can't say. `DocumentView` lives in `src/view/`.

## `AgentEditRooms`

`save(room, batch, record, context, caret)` runs inside the host's command: `commit` the batch, then
`recordWrite` the record with the call context in the same transaction, so a write and its Undo record
land or fail together, then `wrote(record, caret)`, which the server's host turns into the chat's caret
once the command commits. The write plan names the end of the replacement or insertion before the
block diff collapses a shared suffix. The core encodes that point on the planning copy, resolves
it after the batch merges into the room copy, and re-encodes it there. A cursor made from the
CRDT diff alone can stop before unchanged text at the end of a replacement. The caret is not part
of the record: nothing stores it. The record's `delta` is the write's before and after text by block, which
the card and the edits list show; its `edit` is what turn Undo and the model's `undo` and `revert`
take back, whole or not at all, by design §2's Undo rule (`undoInRooms`) in the record's `room`, so
the writer's later edits stay; a Draft turn's restore press takes the turn's edits back the same
way, newest first. The record is self-describing.
`readRoom` returns a copy the core frees; it holds none between calls.

`roomFor` is the one place that picks a chat's room: a Draft chat's fork room from its first read,
with no "does the fork exist" lookup (a fork with nothing stored reads as Live), and Live for a
Live chat or a document only the draft holds.

## `FrontierLookups`

`planning` and `recording` both replay per-document evidence across rooms. `planning` uses
only the results the model saw before this response; `recording` includes newly credited results
for notices. A chat switches between Live and Draft; the core decides whether its destination
room can check out the label snapshot. The ordered block ids still resolve numbers when the
frontiers cannot be checked out. `planningShown` reads the bodies of full block showings for
transcript merge, oldest first. Older result items without a block id do not count.

## `AgentEditCodec`

A command takes one scoped codec at entry. The codec parses and serializes Markdown;
it takes no block labels and records no evidence. The read and edit receipt record
shown links beside rendering, by block id and shown body. The package has no default
Meridian schema. The host's `codeFiletype(documentId)` tells the core which rooms are code.
Their `LoroDocument` reads and writes the same single block as the editor binding; the core
uses `verbatimCodec` (`@meridian/markup`) for their reads, parses and echoes, never Markdown.

## `DocumentView`

Server composition picks one view for new reads, writes, tool schemas, and grep projection.
`numbering.resolve` takes the label snapshot's ordered block ids and returns the exact ids a number
or range names. It returns no answer for slug and other non-positional requests; `resolve` handles
those on the destination cut. The engine remaps positional results onto the planning copy, live
retry or copy source; a write cannot span newly interleaved paragraphs it did not name.
`numbering.labels` labels that same ordered set by block id. The view cleans its own prefixes from
quoted text. The core still tries exact Markdown before that cleaned quote. Whole-document writes
use ids and Markdown without a selector.

Labels, selector resolution and outline sections all use a complete `DocumentProjection`
in document order. Read, echo and grep pick which of those labels to show. A receipt
labels its deleted blocks with the snapshot from before the write. The concurrent notice also
uses that snapshot for removed blocks; it uses the new snapshot for changed blocks when the
result prints new labels.
Hashline keeps the notice's prefixes unique across current blocks and reported removals.
The view also prints label lists in the receipt and concurrent notice; the engine writes
the sentences around them. It controls outline targets, context clipping, draft change lines and how a block
line is printed. With `hashlineView`, labels are the shortest unique sibling prefixes of
`fullHashForBlockId(id)` (at least four digits), and `hash|body` puts multiline bodies on the
next line. Building the model-facing read or edit schema requires those descriptions.
The engine command schemas and the keep-open read parser don't need them.

Results that show labels carry the adapter's stable name. Add adapters to
`src/view/result-view.ts` for replay and keep entries for any format already used by
saved results. The name doesn't select a new view for a chat; only composition does.

## `DocumentLinksPort`

A `prepare` that is never called leaves the operation's scope without the row: an unprepared ref or
address is a snapshot miss (`undefined`), never an invented location.

## `WriteContext`

`responseIdentity` names the response a write is authored in (the host's `ResponseAuthorship`),
separate from the writing session.

## Performance

Multi-block callers project once and serialize from that projection; per-block
helpers rescan the document and can be quadratic.
