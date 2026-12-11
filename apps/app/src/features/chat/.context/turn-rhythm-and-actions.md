# Turn rhythm and settled actions

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [assistant actions](../AssistantTurnActions.tsx)
- [writer actions](../UserTurn.tsx)
- [transcript rhythm](../TurnList.tsx)
- [stopped reply](../TurnStoppedLine.tsx)

The design is
[How the Chat Transcript Looks](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/transcript.md)
and
[Only a finished reply gets the action row](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/turns.md).

## Spacing

`--chat-space-*`, `--chat-card-pad-*` and `--chat-geometry-*` live on `:root` because
portaled menus render outside the chat subtree; scoping them to chat would
collapse those surfaces to zero spacing. `--prose-space-*` defaults keep manuscript
prose at its own values and `.document-prose--chat` alone remaps the tighter chat gaps,
so pointing a default at a chat token changes every non-chat surface.

`TurnList`'s measured `<li>` owns the space between turns, as padding inside the row.
Vertical margins on `UserTurn` or the `AssistantTurn` root put the gap outside the
measurement and break TanStack Virtual's geometry. The hidden action row reserves its
height to prevent hover layout shift.

Card padding tokens are for card surfaces and sibling gaps; buttons and inputs keep
their component-size geometry.

## Which turns are finished

Read the server's `metadata.delivery: "steer"` stamp rather than comparing
timestamps when deciding whether a turn continues a response.

A reply stopped before it produced anything also has no action row: there is nothing to
copy, and Hand off is already on the writer's message above it. Fork is not available at
that spot, an accepted cost. It carries no "Stopped" label and no Retry: a stop is deliberate, and Retry would
resend the same words.

## Edit after Stop

Only the latest stopped reply's writer message offers Edit (the steer if it has
one). A later closing turn makes it history. Restore through the same draft
builder as hand-back and rejected sends: chips remain chips, returned words go
above typed ones, and the caret follows those words. Edit doesn't retract the
original message or reply.

## The action row

Copy strips presentation properties on the HAST tree, never by regex on
serialized HTML (which corrupts code text); stripping `className` leaves copied
KaTeX unstyled. Keep report payloads in a fenced JSON block in both formats.

Cache hit counts only calls that reported cache (so cache writes are misses).
Never derive output speed from `latencyMs - timeToFirstTokenMs`: the server
nulls `generationMs` when backpressure made the measurement unreliable.

## Control placement

Bare transcript rows don't right-align their controls: status dots, times and the
subagent chat icon sit directly after the text, and a fold's chevron leads it (`FoldToggle`), so the writer can see which row a
control belongs to. A card is the exception, because its border already binds the
controls to the row.
