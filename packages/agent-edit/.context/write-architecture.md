# Write architecture

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [write entry point](../src/integration.ts)
- [resolved writes](../src/apply/apply-edits.ts)
- [full replacement](../src/apply/overwrite.ts)
- [link identity](../src/links/assign-refs.ts)

The resolver hands apply typed content; apply never parses or serializes
Markdown. For the host and result seams see [port contracts](port-contracts.md).

## Identity and targeting

- Numbers resolve to IDs frozen for the response; a path fragment is always
  a heading slug, even when numeric. A paragraph number alone cannot replace
  or remove text.
- Every item in a batch resolves on the same snapshot. Splice matches touching
  the same blocks together before lowering so their offsets cannot shift
  underneath each other. Inserts at one point follow array order.
- Try an exact quote before Markdown or typography fallbacks. Fallbacks locate
  offsets, never rewrite replacement text. Blank lines within the match can be
  replaced, but separators at its edges cannot. An insertion beside an entire
  leaf block becomes a sibling.
- Parse text in the destination's open containers, not on its own. Serialize
  the whole document before choosing block bodies: prefixes depend on
  neighbors. A copy drops shared source containers and takes the destination's.
- Lower against the read, not the current room. A word the model kept can
  disappear if the writer deleted it, even when the result is a fragment. A
  replaced word lands whole; trimming its shared edges can lose model letters.
  An insertion-only run keeps the old character ops. Do this per word change
  before joining neighboring deletions.
- For a deletion with a space on each side, preserve the one typed by the
  editor of the adjacent kept word, defaulting to the following space.
  Read editor IDs on the planning view. Keeping the space attached to deleted
  words can make the writer's subsequent Ctrl+Z glue two surviving words.
- Marks absent from the active codec's wire format follow word correspondence,
  not splice boundaries: kept words keep their marks, replaced words inherit
  by order, and deleted words take theirs away. Markdown comment links use the
  same correspondence when omitted from a rewrite, even though the codec
  serializes them. Classify the scoped target, not just the stored href. An
  explicit link wins over a carried link on the same words because Markdown
  links cannot nest. Never overwrite attributes absent from the codec round
  trip, such as an in-flight upload token.
  [Lowering probe](../../../tools/qa/probes/lowering/lowering.md).
- Preserve IDs on kept nodes and assign fresh IDs to inserts and copies.
  Reserializing an existing document from equivalent Markdown loses CRDT
  identity and is not a merge strategy.
- A whole-file write uses a comparable read or the fully shown blocks. With
  neither, it replaces the document as it stands, keeping its file identity.

## Room copies

Each call owns a disposable room copy. Attribute commits from the host's
response and turn, not the transport or session.

## Results and lifecycle

- Save the typed result beside its rendering. Do not parse the model text back.
  Labels on stored results must survive document reorder.
- Echo quoted text verbatim. Truncation can drop a suffix, but normalizing
  whitespace can break an exact match against what was just shown.
- Never tell the model to reread or repair a merge. A returned or missing
  target carries the current view so the next write can use it. A missing
  insertion anchor can still locate new text through its CRDT history.
- Tool IDs are response-local; deduplicate in the host using both response and
  call. Copy sources come from host read results so spaces and blank blocks
  survive. Namespace commands are the host's and use the same result envelope.

Product rules: [the model's view][view] and [editing and reversal][reversal].

[view]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/model-view.md
[reversal]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/agent-editing-and-reversal.md
