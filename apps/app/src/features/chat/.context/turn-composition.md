# features/chat — Process/Text/Artifact composition model

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [turn layout](../AssistantTurn.tsx)
- [tool disclosure](../ToolRow.tsx)
- [artifact presentation](../ArtifactGrid.tsx)
- [scrolling container](../TurnList.tsx)

Partition on ordered block type, not streaming or settlement. Process groups
visible reasoning and tools in a default-collapsed fold; prose and artifacts stay
visible. Hidden protocol rows drop rather than fold, but a refused invocation
without a card keeps its failure row. Use positional keys (turn and sequence),
not block IDs that may change in flight. A process group keeps its first block's
key and never regroups at settlement.

## Durable cards and deliveries

Use normalized run identity and delivery mode. A saved card with no live lease
is unknown, not running; child execution, not parent admission, owns its terminal
state. Each admitted card-bearing invocation retains one card and its bound
Agent definition. Don't parse model output to recreate it. Keep causal delivery
rows even when the launch card shows the finish too. A delivery with no preceding reply has its own row; a writer message never
becomes a delivery row.

Keep messages queued while Ask blocks delivery, including while this tab sends
an answer. The answer draft is tab-local and survives takeover unmount or
failure; an ended ask returns unsent own-answer text to the composer. An invalid
answer returns to the question named by the refusal. The receipt precedes deliveries
under the asking turn because those arrived later.

## Scrolling and run state

Never read layout per streamed token; pin and reconcile scroll geometry using
cached heights ([scroll-follow](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/composer-and-queue.md)).
Jump-to-latest visibility is a pure geometric fact (`!following` and more than the bottom threshold away from `maxScrollTop`), never a sticky flag.
No child transcript surface adds a scroller.

Restore position and follow mode from the chat's measured viewport record, not
a route-wide restoration (it puts the previous chat's offset on the next one).
The app and CLI read run state through the shared thread-client selectors.

## Tool presentation

Tool rows that call writes show edits whether the reply wrote into a draft or auto-applied.

[`tool-renderers.tsx`](../tool-renderers.tsx) keys must be real runtime tool names; a renamed tool
silently falls through to the default, so check keys when either side changes.
Unknown tools show a humanized name only, never arguments or paths; raw payloads
stay out of chat ([tool expands](tool-expands.md)).
