# Composer write mode

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [mode and draft choice](../composer/work-controls/WriteModeControl.tsx)
- [Work binding](../ComposerWorkControl.tsx)
- [placement](../ChatComposerToolbar.tsx)

## Binding

The draft dock and composer share the displayed chat's Work binding; the review
boundary is document-host scoped. Resolve No Work from the project's No Work row
instead of defaulting to the first Work. The writer moves a chat through
`ComposerWorkControl` and the model through its `work switch`; both set the same
placement. Work management and navigation never move a chat (see [the binding
lifecycle](state-machines.md#composer-work-binding) and [server
rules](../../../../../server/server/domains/runtime/.context/tools.md#permissions)).

The toolbar's placement and focus are in the
[composer-toolbar contracts](../composer/toolbar/.context/CONTEXT.md).

## The value and the switch

A mode choice dispatches a `write_mode` control through the chat's submission
journal in order with surrounding messages. Picking a Work in the new-chat
composer keeps the mode on screen.

The same menu chooses the chat's draft: Auto-apply, then the Work's drafts, then
New draft. Drafts exist only in Works, so a No Work chat writes with Auto-apply
and its composer has no Auto-apply/Draft chip. Choosing a draft is not a mode
switch: picking a draft or New draft while on Auto-apply sends the writer's
`write_mode: draft` control beside `PUT /threads/:id/draft`, which goes through
the runtime's switch boundary and updates the Work default. Composer choices
never change the sidebar's Work, draft or Live/Draft choice: what the writer looks
at and where a chat writes are separate choices, so switching chats never moves
the editor. The Versions menus tag the on-screen chat's draft "This chat" instead,
and the draft dock's Show changes moves the sidebar to the chat's Work and draft.

Each assistant turn records the chat's write mode when it is created. Tool
vocabulary and receipts read that recorded mode, so a later switch can't rewrite
history after reload.

- The first record is always a snapshot. A frame or answer before it extends
  nothing, so a failed first load shows no rows and announces nothing.
- An unanswered intent is laid over the record even if the record already includes
  it; the answer's record version bounds the effect.
- One reducer decides what is news. A pending switch learned from a live frame or
  answer after the first record is announced once; a snapshot, a replayed frame and
  the apply are silent.
- One switch view host per chat per tab.

A pending switch reads "queued" only while its record item is `waiting`; once
the next run will apply it, it reads "Switched to …" and sits before a Retry's
stand-in, where its turn lands (`controlSlot`), not at the tail. An applied
switch's `write_mode.switched` frame carries its anchor; if the
anchor isn't in the transcript, hold the turn out until the subscriber's gap-only
refresh brings both.

A write-mode switch never patches caches; queue, cancel, `switched` events and
other-tab record changes invalidate the Works and project thread-list reads.

The mode chip names the mode, or the draft's name when the Work has more than one
draft, never the pending draft count, and folds into
overflow last so the writer sees how the AI will write before sending. The dock
waits for its draft list; loading must not read as no pending changes.
