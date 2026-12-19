# Context filesystem contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

ContextFS reads and writes content behind mount addresses. File policy decides who can read or
edit and where a model write lands. An address identifies a node, not a grant.

## Agents locations

Under `.mars/`, a `.md` file is an ordinary Markdown document and every other tracked package
file is a `source` document (`packageDocumentFilename`). Both keep their literal
filename in the tree, including extensions. This keeps a Markdown file and a
resource directory with the same stem independently addressable. The room schema
is unchanged. Mars, not the document kind, decides
which Markdown files are Agents or skills, so prose copied to an Agent path is read as one. Package status ignores an empty Agent or skill until its room has been saved: its tree
entry can arrive before its template. Space and account `.mars/` stay Live in every mode;
Save, Import, Update, and whole-package Trash publish package revisions. On update, remove an empty import-owned folder or the next resolve
can read it as a hand-made dependency.

## Addresses and ownership

- `/` is the Space root; `.meridian/` also contains virtual mounts. Work and chat handles name
  owners; labels are not identifiers. A chat handle names its lineage's Scratch but only that
  chat's uploads. Bare Scratch follows `scratchOwnerFor`; the locked No Work row never owns it.
  A handoff starts a new lineage. Writers can take notes out of a lineage but
  cannot create or move files into it, because lineage Scratch holds the AI's
  working notes ([Scratch](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/scratch.md#lifecycle)).
- `~/spaces/me/` is relative to the authenticated viewer and has no mount row; it is attached
  by default and detachable per member per Space (`space_members.personal_detached_at`), so
  both `projectSpaceMounts` and `resolveSpaceMount("me")` gate on that state. Home's list
  is separate from the Personal Space. Explicit mount aliases use the mount node's Live
  segment; `me` is reserved. Read-only attachments show Live; editable ones may show a
  draft. Mounts hide the target's control folders and its own mounts, including in search
  and Copy. A standalone Copy into a mount writes Live; a model move across places copies
  into the granted destination and leaves the source.
- Use replayed `segment` to walk or spell an address; use `name` for display. The latter
  already includes the extension. A literal path match wins over an alias regardless of
  kind; a document lookup can skip a folder to try the alias. Only links may also try a
  unique match with the registered extension omitted. Names can repeat; replay gives each
  later twin an address with an ID suffix. Do not choose a free name on behalf of a writer.
- `skills://` reads model skills; it is not a ContextFS mount.

## Access and views

Resolve through the unified Context port instead of choosing adapters at the call site.
Use each document grant's destination to read or write its text, regardless of chat mode or
the tree path that located it. Only a call without a document decision falls back to the
address's placement rule. Space `.mars/`, Scratch and uploads are Live. Archived and retained deleted
owners still resolve, but new joins are read-only. Writes already on their way still
land in their draft or Scratch. Restore can expose lineage Scratch again: hiding a
lineage loses authority, not content.

Recheck scoped edits under the owner keys. Lifecycle-owned writes may have no bound grant.
Read paths must not provision sources. `DocumentRevisions.current` reports revisions in the
thread's granted view, and no revision for a denied document. Stable IDs do not establish
authority. See the [file policy](../../file-policy/.context/CONTEXT.md) and
[content lifecycle](state-machines.md) for access and Trash.

## Notes for a document

A note (tree kind `note`: a document whose only hidden folder is `.context`) is **for**
document D when D's text links to it or its chapter link names D, and D is a visible
`normal` document; links from or to notes and comments make no "for". `note-links.ts`
answers both halves for the Notes popout and Files: the chapter link comes from the
comment pipeline (`tree/chapter-links.ts`, kind `note`), read in the selected Draft; the
prose half comes from Live `document_links`, so in a Work it counts each chapter's Live
text until Apply. A note save sends `notes-hint` with the note's id so clients patch that
one note; tree changes (moves, renames, Trash) reach clients through the tree version.

## Grep

Prose search includes `.context/` notes unless another dot folder contains them.
It skips comments and all other dot entries. That filter is not an access rule
for mounts or archive export.

Check readability before matching or counting. Use collab's stored text only when it matches
the reader's view; ContextFS does not read block tables. Match lengths and anchor offsets refer
to the text view, not serialized link destinations. `term` is the actual writer text the app
uses to find the passage again.

RE2 avoids backtracking, but a match can still run for a long time and cannot be interrupted
inside the engine. Keep matching in workers that can be terminated at the deadline. The pool is
process-wide; queued work spends its own deadline waiting. The worker entry must work both as
a bundled Nitro worker and as a TypeScript worker in tests. A deadline returns partial results;
beyond the file limit, only matches available from stored text are counted. An inexact total
is a lower bound.

## Writes to the tree

Only [the list store](../../tree/.context/tree-list-store.md) writes projected rows. A create
puts the record, first text and arrival in one transaction. Bind links from the address
replay actually awarded; never overwrite a file because it already has the requested name.
A draft-only create seeds the fork over empty Live. The model's receipt shares the tree
command's transaction. Move, rename and reorder inside one list write no text. A move can
bring a node back from Trash. Across places (two lists or Live and Draft) the action is Copy. Chat attachments have no
tree node or Trash entry.

## Copy

- One command per drop; overlapping selections collapse to their outermost roots. Follow
  source and destination folder IDs, including in Trash. A moved parent is still the
  destination; creating into a trashed one can restore it. A gone source or a root that
  would copy into itself is left out without dropping other roots. Copy into a closed
  Work can land there; it cannot land in a purged draft.
- Read the subtree and each room once before the standalone command; the source lists are
  not locked and the reads are not one database snapshot. The browser waits for its own
  pending document edits before sending the request. Copy does not wait for other tabs.
  Preserve sibling order. Roots keep their names even when replay has to disambiguate paths.
- Stage objects and bind text before taking the destination key; a source room load can
  take another connection. Replanning for a moved destination uses the frozen source cut.
  The whole identity map exists before binding, so links inside the copied set (including
  settled ahead refs) point to copies; outside links keep their targets. A drafted source
  spells links in its draft tree, even where it reads unmodified Live text.
- Copy expands the source cut to living comments owned by the chosen chapters. The chapter
  and its comments share the identity map; each cloned comment names the cloned chapter as
  its owner but inherits no author-delete grant. Extract uses the same copy and records the
  cloned comments among the source documents' successors. Freeform notes follow ordinary Copy.
- A stored command outcome prevents a replay from creating more copies. Only keep staged
  objects named by a committed write; rollback releases them, but a process crash can
  leave an orphan. Copy's Undo deletes the new identities through ordinary tree deletion.
  No Copy changes the source.
- **Extract to Space** prepares under the source write key instead: the copied subtree and
  the subtree sent to Trash must be the same. Space creation, Copy, mount, successions
  and Trash commit together.

## Document content and filetype rules

One rule, `fileKindOf` in `@meridian/contracts/protocol`, decides whether a new file is a prose
document, a text file, or a stored file from its address, how it arrived (`typed`, `upload`, or
`program`), and its bytes and sniffed MIME type when present. Kind is decided once at creation
and stored on the node; callers that already have a node read its stored filetype and never
recompute it from the path. A `program` create at a name the Space holds lands in that node only
when it has the same kind (prose, text or stored, for `ensureTracked` and `writeBinary` alike);
otherwise the two files are twins, so a build output never overwrites a chapter. An address
pinned by `~<id hex>` names its node, whatever kind its name implies.

Resolve the persisted schema before reading, writing or seeding text. Do not let a rename
convert between document and code schemas or between tracked text and a stored file: a name
change is not a content conversion ([#212](https://github.com/haowjy/meridian-flow/issues/212)).
Stored-file types come from the blob and cannot project as tracked text; otherwise a derivation
can treat a binary as an empty room and overwrite its size with zero. Storage's
[preview contract](../../storage/.context/CONTEXT.md#previews) decides what can be drawn.

## Links, arrivals, and addresses

Stored links name identities; Markdown names paths. Use the same scope in ContextFS and collab
and spell relative to the holder in the selected view. A move or rename does not edit holders.
An ahead ref binds to the first Live document its address reaches, not a later occupant.
While waiting for Live, it can bind separately in each draft. A move preserves that binding,
Discard clears it, Apply promotes it if that identity lands in Live, and Undo can return the
binding to the draft. Register refs under the target owner's key, including an account key for
Home paths and the root ID for lineage paths. Settle arrivals with replay, including a restore
that reveals paths without changing the list. Use a known target ID at registration only if
the target still belongs to the list and is visible in the appropriate view.

A ref-less path resolves in its typed scope; only chat looks at previous locations after a
current miss. A bound link follows an extraction's successors only while the original is
in Trash or purged. Check access at every step and stop on a cycle. A Live original stops
the chain. Cross-Space links spell through a readable mount or as an `unmounted:` label,
which is not a Context address. A denied reader gets no target location. Lineage ownership
does not select a viewing draft, so never use its root chat as a substitute for the reader.

Resolving an address grants no access.

## Import reveal

Stage room rows under the planned IDs before placement. Reveal admits all creates,
records metadata and registers the imported docs' ahead refs in the transaction that
finishes the import. The list store also settles refs already waiting for those paths.
