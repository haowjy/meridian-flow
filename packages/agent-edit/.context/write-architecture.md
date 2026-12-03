# Write architecture

`tool/edit-core.ts` is the composition facade. The resolver-to-apply currency is typed
ProseMirror content, not Markdown strings or raw CRDT updates: `applyEdits` never
parses or serializes. Resolver and apply code use the core's `LoroDocument` and
`LoroBlock` types.

The model's view, frontiers and the concurrent-change listing are in [The Model's
View][view]; undo and revert are in [Agent Editing and Reversal][reversal].

## Identity and targeting

| Change | Edit item |
| --- | --- |
| Replace or remove text | Quote it in `oldText` (it can span paragraphs). Give `newText`, or `newText: ""` to remove. Narrow the search with `in` (a paragraph number or range), `around` (near a paragraph number), or `path#heading-slug`. |
| Insert new text or copy blocks | Give `position: "before"` or `"after"` and `newText` or `from`. Insert beside `oldText` (new text only) or a single block named by `in`; otherwise insert at a document or section edge. |
| Replace or remove a whole section | Give `path#heading-slug` and `newText`, or `newText: ""` to remove. The heading bounds the replacement. |

A paragraph number alone cannot replace or remove text. A path fragment is always a heading slug, even when it contains only digits.

- Navigation and echo use permanent block ids. A paragraph number means the id at that position
  in the snapshot frozen for that model response, even if a sibling call has
  shifted it. The next response can use the labels shown by earlier calls.
- A batch resolves every item against one snapshot. Text matches that touch the same
  blocks are spliced together before parsing and lowering; independently lowered offsets
  in one paragraph would shift under each other. Overlapping spans fail with their item
  indexes; inserts at one point follow array order. The core applies the plan and records
  one receipt, or saves nothing.
- A text edit matches the Markdown view exactly before trying the quote with its view prefixes stripped or
  folding typographic punctuation and spaces. It tries the codec's canonical Markdown last.
  These fallbacks find source offsets; they do not change the replacement text. A spelling-only
  no-op says how the text is stored. An insert beside a whole leaf block, such as `---`,
  lands as a sibling instead of splicing Markdown onto the same line. After mapping the match to source offsets, the resolver
  clips it to the first and last block bodies it actually overlaps. The blank lines that
  separate blocks in the view count for matching but are not replaced when they sit at the
  match's edges; blank lines between two matched block bodies are replaced.
  The resolver reparses each spliced block group and word-diffs
  each match's window (`cutTextWindows`). A word outside the match anchors nothing and a word
  inside it that the model kept is not written. If windows can't be mapped, it word-diffs
  the whole block.
- The model's text is parsed where it lands, never alone. Every parse of it (a write's
  content, a find's spliced group and the windows cut in it, `shownNode`'s round trip) takes
  `{ within: open }`, the `open` of the block it lands beside: the first block a replace or
  find covers, the block an insert goes after or before, none for a whole-document write. The
  codec parses a stub that opens the same containers, then drops the stub's blocks, so indenting
  a line or writing `>` places it under the containers there. The block bodies a find
  splices and `lowerBlock` compares come from one serialization of the whole document
  (`documentEntries`), because a block's prefix depends on its neighbours. Copied blocks lose
  the containers they shared in their source and take those of the block they land beside
  (`landCopies`). A new quote written next to an existing quote joins it: only the editor
  writes `|`.
- A write is planned on the model's view and never reads the room; the one thing it reads beyond
  the view's text is who typed each character of the view (below). `lowerBlock`
  (`resolver/lower-block.ts`) lowers the rewrite of a block into operations (`EditOp`):
  per textblock at any depth (a paragraph or heading, code block, or a paragraph in a
  table cell; a list item or a quoted paragraph is a paragraph with nesting attributes), text splices with format ranges; per node at any depth,
  attribute sets (a paragraph's heading level, a task item's `checked`, a code block's language);
  for an inline atom the model kept (an image, a line break), attribute sets
  addressed by its unit; and for a container whose children differ (a table that gains a row),
  `insert` and `delete` of nodes, the children paired by `correspond`. A unit is one UTF-16 code unit of text, or one inline atom. The
  model's changes come from the word diff, over a find's windows or the whole block (`wordDiff`: it splits words with
  the review tokenizer (`segmentText`), so each character of a script written without spaces (Chinese, Japanese, Thai) is a word, and the word the model
  changes is the unit that lands; an atom is one token, compared by type, and a changed attribute is an attribute set;
  formatting is not part of a token). A changed run that only gained characters (the old run is a subsequence of the new)
  writes just the insertions (`retainShared`), so the old characters keep their ops; any other change writes the run whole.
  This runs on each word change first. Then changes that delete text and that only whitespace
  separates become one change; an insertion never joins them, so `the cat dog` → `the cats hound`
  still writes just the `s`, and a writer's `r` typed into `cat` meanwhile gives `carts`. A change
  that deletes words takes one bordering space with them and keeps the other: the one whose
  editor also typed the kept word beyond it, read with `LoroText.getEditorOf` on the view
  (`LoroBlock.unitEditors`; an editor is a Loro peer, one per editing session), else the
  one after. The take stops short of a neighbouring insertion's point. The word diff alone keeps
  either of two equal spaces, and when it keeps the one the writer typed beside words the model
  deleted, the writer's Ctrl+Z takes that space out and glues the model's words (`before we of
  course are able` rewritten as `before we can go` gave `before wecan go`). Editors come from
  the view, never the room: they are part of what the model read, so the plan still depends only
  on the read. A space typed during the write is not in the view, and the default side decides it.
  A comment (any mark with `markdown: false`, which the model cannot see or write) follows the
  word diff, not the written changes (`carriedMarks`): a unit the model kept keeps its comments,
  and a changed run's new words take those of the old words they stand for, paired in order
  (`one, two` → `three—four` puts `one`'s comment on `three` and `two`'s on `four`), as bold the
  model could see would. A space between new words keeps a comment only where the words on both
  sides have it and the old space it stands for had it. Words the model only deletes take their
  comments with them. Nothing new is stored and nothing is reported. The marks ride in the
  splice's content, so the one text write sets them.
  Every operation is made and Loro merges it,
  as for two people. The lowering never reads the room, so text the writer deleted since
  the model's read is no input to it. The owner chose that the writer's edit to a word the model kept wins, even where that
  leaves a fragment. The model is one more collaborator: nothing tells it to repair a merge, and the
  result only lists what the writer changed (`sighed softly` over a deleted `sighed` lands `He softly,`;
  `DRAFT-B3 line.` over a deleted `DRAFT-B line.` lands `3`). A word the model
  replaces lands as the model's whole replacement: `Gamma` over a deleted `Beta` lands whole, because a trim of the
  shared edges loses model letters (`Gamm`) and was removed. The apply step never reads the room either: the update deletes what the model's
  view held, including units the writer has since deleted, and Loro merges it. The write's
  record is its `delta` (the blocks before and after, in the model's view), so the record and turn
  Undo never claim the writer's deletion. An attribute the codec does
  not write (`uploadToken`) is never set: the model's node is compared with what the codec
  shows of the node it saw (a round trip of the top-level block, read where it sits), so a model edit to a
  paragraph leaves an image whose upload is in flight alone.
- Block ids (`id` on every block): the model's Markdown has none, so `LoroDocument.project()` hands the
  resolver nodes with ids removed, and a block it leaves alone still compares equal to its own
  Markdown. A block edited by operations keeps its id; an inserted block, and a node inserted
  inside it, take fresh ids (`withBlockIds` in `applyOps`).
- `lowerBlock` is total for two blocks of one type: a block is never rebuilt, so it keeps its id.
  An inline atom added or removed is a splice of the block's text.
- What that guarantees, for a block it keeps, and no more:
  - The write's record holds only what the model changed in the room it merged into, so
    Undo restores the writer's exact text.
  - The model's new text lands where the model put it, even beside or in place of deleted
    text, so pieces such as `the, steadily moving train` appear. Nothing marks or reports
    them; the echo shows the merged text.
  - Words the writer deleted can still appear as the model's text: the model's new text
    may contain them, and when the model moved text past a deletion, the half of the
    move that lands can carry them (`First. Second. Third.`, `Second. ` deleted, written
    as `Second. First. Third.`, gives `Second. Third.`).
- The view keeps the room's deletions. Never drop them from the view and re-diff: the
  word diff would then place the model's text at the dropped run's edge, where Loro
  orders it against what the writer typed there by peer id (`He  loudlygroaned.`).
- What the lowering does not cover:
  - A write that removes a block and adds another (merging or splitting top-level
    paragraphs) writes no record of the move. Typing the write didn't read brings the
    removed block back beside the added one (`answerRemovals`), so those words can show
    twice; text deleted from the removed block can come back in the added one.
  - Two changes the model makes to one word where the writer retyped it merge by peer
    id, as two people's concurrent typing does.
- Equal serialized content does not preserve CRDT identity or history, so rebuilding an
  existing copy from Markdown as a merge path loses both.

A whole-file write uses the model's comparable read, or merges against fully shown
blocks when that read can't be checked out. Without either, it replaces the document as
it stands. The existing path keeps its identity; a write does not make a second document.

## Room copies

- A call reads one copy of the room's docs (`AgentEditRooms.readRoom`) and frees it at the call's
  end; every write is planned on that copy at the read's frontiers (`docs.at`), with a fresh peer.
- Forward-write attribution comes from the commit message (`by: {turn}`, `commitMessage`) and the immutable
  receipt, never transaction-origin identity.

## Results and lifecycle

- `renderAgentEditResult` is the only path from typed result to model text. Hosts keep
  the typed value beside the rendered text and never parse text back. The result stores the
  chosen view's labels (`hash` and `deletedHashes` in the v1 envelope), so re-rendering doesn't
  relabel an old reference from today's document order. A block item's `blockId` is used as
  evidence, not printed. The numbered view puts paths, edit handles and draft status in one
  header. An edit echoes changed paragraphs and a neighbor on each side, followed by any
  concurrent notice. The header explains which old numbers shifted.
- Echo text is verbatim and exact-matchable: truncation may drop a suffix but never
  normalizes what it keeps, because a whitespace-collapsing cleanup breaks the model's
  retry on text it was just shown (find-all deletion legitimately leaves double spaces).
- A write's result names, by paragraph number and author, the blocks others changed after the
  model last saw them in full. It marks removed positions as historical. The list never tells the model to read again or to repair a merge: the write
  landed, and the next write plans on what the result showed. Authors come from the changes' commit messages
  (`tool/observation.ts`), never a text diff. A writer prints as `user`.
- A result never tells the model to read again or to retry. A write that cannot land because the
  document changed under its view answers `returned` (`returnedWriteResult`): the block it named
  is gone (`block_gone`), or the host found its Work closed or its document removed. Text edits
  to a hidden block with restorable draft history still land: the room decides what returns. The result carries the
  document as it stands, recorded as the model's latest view, so its next write plans on it. A
  paragraph number the view does not hold (`not_found`) carries the current text for the same
  reason. An insert whose anchor block was deleted is not missing its target: it is new words,
  applied on the view, and Loro places it where the anchor was. An undo
  or revert that finds its text applied, discarded or changed since is `done` and says what was
  left (`cant_*`, `insufficient_*`, `nothing_to_revert` are outcomes, not errors).
- Provider tool IDs are response-local: the host keys a write by response and tool call, so
  a later response reusing an ID is a new attempt. The package keeps no idempotency of its own.
- Copies pass nodes from host read results rather than reading source documents inside
  the kernel, so whitespace and blank paragraphs survive and copied blocks receive fresh
  identities. The host passes each batch copy under the index of the item that names it.
- The engine accepts `edit`, `create`, `undo` and `revert`. The host handles the
  namespace commands `move` (including from Trash) and `delete` and reports
  through the same envelope.

[view]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/model-view.md
[reversal]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/agent-editing-and-reversal.md
