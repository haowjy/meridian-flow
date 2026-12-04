# features/chat — Activity row anatomy

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [row structure](../ActivityRow.tsx)
- [document doors](../DocumentName.tsx)
- [tool verbs](../command-descriptor.ts)
- [subagent cards](../subagent/SubagentRow.tsx)

How one tool row is composed. The model above it is
[turn-composition.md](turn-composition.md); what opens behind a row is
[tool-expands.md](tool-expands.md).

## Names are doors

[`DocumentName.tsx`](../DocumentName.tsx) renders every document name in the timeline and alone decides
linkability, so renderers hold no navigation policy.

- One predicate answers linkability and navigation. Deriving "is this a link" from
  anything else brings back a control that looks live and does nothing.
- Parse a `write` path with the tool grammar before asking whether it can open.
  A bare path such as `Chapter 1` names a manuscript document, not a relative href.
- A door is muted with a persistent underline; a plain name is `--prose` with none.
  Muted and undecorated reads as a control turned off.
- The timeline promises the URI the agent used, not that the document still
  exists. Pre-checking the cached context tree would make one row link or not by
  cache warmth; a missing document says so at the destination.
- `insideDoor` is for the receipt's full-width document rows, whose ancestor is
  already the door: a door inside a door is invalid HTML and a second tab stop.

## Two actions, one row

A row expands; a name inside it navigates. The large forgiving target carries the
safe reversible action, and the small precise one carries leaving the transcript.
[`subagent/SubagentRow`](../subagent/SubagentRow.tsx) splits the same way.

`ActivityRow` is a stretched button: an empty absolutely-positioned toggle after
the title, with the door lifted above it at `z-10`. They have to be DOM siblings:
a door authored as a JSX child of the toggle is not rescued the way the HTML parser
rescues static markup.

- The stretched area covers the title row only, so a click inside an open expand
  can't collapse it.
- The title row can't clip: the door grows past its line box to a ~37px touch
  target. Each title renderer truncates its own content instead.

## Tone

The glyph carries shape only, one per command. The `work` family shares the Work
mark, which says "this touched your Works, not your book".

Nothing in the row tints for a mutating command. The verb already says it, and the
receipt reports what landed rather than what a command intended. Jade in the
timeline then means one thing, a door; a second jade would cost the door its only
signal.

## Verbs and tense

[`command-descriptor.ts`](../command-descriptor.ts) also feeds `useLiveTurnAnnouncements`, so the visible row
and the announced string can't drift. A tool call without a result stays active
while the turn streams, even after a snapshot has its full arguments. A partial
write names no document, because its path hasn't settled.

## Expands

- Whatever answers "is there anything here?" has to agree with whatever fills the
  expand: parse once and use that parse for both, or use a payload contract strict
  enough that its shape is the answer. A second validator beside the real one is
  how they disagree.
- `ToolRenderer.expand` returns a builder, because a settled turn holds a dozen
  closed rows and none should parse grep results.
- Open state is local to the row. Process folds live and settled alike, so
  settlement is not a remount and the state needs no hoisting.

## Subagent cards

Keep the launch card at the starting turn and the quiet completion at its
delivery turn. A long run can finish many turns after its card. Only the explicit
Open action navigates to the child chat. The composer's Stop affects this chat;
a background card has its own Stop. The parent holds no live copy of the child's
execution, so read its snapshot before issuing Stop. Only direct children are
sent to a thread; a subagent's path row reads its direct parent's activity.
