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
Live chat. If only the draft holds the document, the fork has an empty Live base.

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
retry or copy source. Reads and copies skip missing ids, but an `around` read needs its
center and any positional read needs at least one survivor. A write needs every selected
paragraph in order and cannot span newly interleaved paragraphs it did not name.
`numbering.labels` labels that same ordered set by block id. The view cleans its own prefixes from
quoted text. The core tries exact Markdown before that cleaned quote, then folds
typography and finally tries the codec's canonical Markdown. Whole-document writes
use ids and Markdown without a selector.

Callers pass the labeller the ordered block ids of the snapshot they are keeping or recording.
Read and echo number the cut they record; grep can seed but not replace a snapshot.
The draft changes view numbers only paragraphs in the latest recorded snapshot, which can come
from an earlier tool in the same response. It does not replace that snapshot. Positional read
selectors still resolve against the snapshot frozen for the response. A receipt labels its
deleted blocks with the snapshot from before the write. The concurrent notice also
uses that snapshot for removed blocks; it uses the new snapshot for changed blocks when the
result prints new labels.
The view writes the 1-based labels as `1: body` and collapses adjacent labels in
notices. Edit results print changed blocks and their nearest neighbors. A shift
hint compares the reply's frozen labels to the receipt's current labels; a
bounded range means only those old numbers moved by that amount. The core
credits full neighbors as seen, but not clipped neighbors.

Building the model-facing tool schemas requires the view's descriptions.
The engine command schemas and the keep-open read parser don't need them.
Saved results carry the adapter's stable name; register its renderer in
`src/view/result-view.ts`. The legacy hashline entry can only replay saved
text and labels; it cannot resolve a new tool call.

## `DocumentLinksPort`

A `prepare` that is never called leaves the operation's scope without the row: an unprepared ref or
address is a snapshot miss (`undefined`), never an invented location.

## `WriteContext`

`responseIdentity` names the response a write is authored in (the host's `ResponseAuthorship`),
separate from the writing session.

## Performance

Multi-block callers project once and serialize from that projection; per-block
helpers rescan the document and can be quadratic.
