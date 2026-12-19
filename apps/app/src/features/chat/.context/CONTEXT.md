# features/chat — Context map

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [chat surface](../ChatView.tsx)
- [transcript viewport](../TurnList.tsx)
- [turn ownership](../AssistantTurn.tsx)
- [message composition](../ChatComposer.tsx)

[Turn composition](turn-composition.md) covers the shared view model. See also
[activity rows](activity-row-anatomy.md), [turn spacing and actions](turn-rhythm-and-actions.md),
[tool expands](tool-expands.md), [edit receipts](turn-edit-receipts.md),
[write target](composer-write-target.md), [failure cards](failure-cards.md),
[compaction](compaction-surfaces.md), [fork and handoff](fork-and-handoff.md),
[failed-reply Retry](failed-reply-retry.md), and [live updates](thread-live-updates.md).

Unadmitted messages belong to
[`client/chat-submissions`](../../../client/chat-submissions/AGENTS.md). The
composer clears when the journal accepts ownership, not when the network
completes. Pending upload bytes don't persist; uploaded reference atoms do.
`CreationComposer` sends through the route-owned pane-aware command and writes no
URL.

Child-thread doors use the project shell's `ChatThreadNavigationProvider`, so a
child opens in the same project address space rather than in a second chat shell.

A connected-app chat (Claude.ai and others over MCP) takes the same `ChatComposer` with
`plainText`: no references, skills, chat commands, attachments or Agent picker. Its app reads
only the message's text (`inboxMessageText` returns `body.text`), so a picture or a skill would
send and vanish, and a reference pill would reach it as a bare link it may not resolve. Allow one
when delivery renders it for the client. What the writer sends there waits as a queued message
until the app's next tool call, under one "Waiting for … to check in" line; Fork sits in the
header as Continue in chat.

Durable change detail renders only through the owning turn receipt; the transcript
adds no conversation-wide aggregate record.

## Render stability

Context values for failure cards, derivation actions and subagent activity keep
their reference until their own facts change, and failure-card readers pass one
anchor's cards through a memoized view, so a change at another anchor doesn't
redraw a settled row. Event callbacks publish the latest committed render before
paint: a render-time ref write can otherwise expose speculative scope or store
actions to operations from the visible screen.
