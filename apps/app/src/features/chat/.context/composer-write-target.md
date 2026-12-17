# Composer write target

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [target choice](../composer/work-controls/WriteTargetControl.tsx)
- [target selector](../useChatWriteTarget.ts)
- [Work binding](../ComposerWorkControl.tsx)
- [placement](../ChatComposerToolbar.tsx)

## Binding

The draft dock and composer share the displayed chat's Work binding; the review
boundary is document-host scoped. Resolve No Work from the project's No Work row
instead of defaulting to the first Work. The writer moves a chat through
`ComposerWorkControl` and the model through its `work switch`; both set the same
placement and reset the write target to Auto-apply (`writeTargetAfterWorkMove`).
Work management and navigation never move a chat (see [the binding
lifecycle](state-machines.md#composer-work-binding) and [server
rules](../../../../../server/server/domains/runtime/.context/tools.md#permissions)).

The toolbar's placement and focus are in the
[composer-toolbar contracts](../composer/toolbar/.context/CONTEXT.md).

## One value, one command, one reader

A chat has one stored write target: `threads.draft_id` (`null` = Auto-apply,
`DraftId` = Draft N). Every new chat starts on Auto-apply (`initialWriteTargetForWork`),
including in a named Work, and Works start with zero drafts until the writer or
model creates Draft 1.

- **One command:** `useSetChatWriteTarget` enqueues a `chat_draft` command on
  `chat-draft:${threadId}` (and also joins `work-drafts:${workId}` when
  `create: true`) and sends `PUT /threads/:id/draft`. Picking Auto-apply,
  picking Draft N, and `+ New draft` all use this single command; there is no
  `POST /controls` switch path.
- **One reader:** `useChatWriteTarget` projects pending `chat_draft` commands
  over both the project thread list and the single-chat snapshot, so composer
  chip, dock, toolbar, and Versions menu always agree in the same frame and
  survive reload with zero flicker.
- **Running reply cue:** `useChatWriteTarget` compares `thread.draftId` against
  the active running turn's pinned `turn.draftId` to compute `takesEffectNextReply`.
  The chip updates immediately to the chosen target (no suffix or banner); inside
  the target menu, the running turn's target row carries a muted `"This reply"`
  note (winning over any pending-change count on that row) until the reply ends
  or the writer picks that target back. When the next reply starts on a different
  target than the previous assistant turn, the server inserts one writer-only
  `write_target_switch` divider via `meridian.turn.created`.

Drafts exist only in Works, so a No Work chat writes with Auto-apply and its
composer has no target chip. Composer choices never change the sidebar's Work,
draft or Live/Draft choice: what the writer looks at and where a chat writes are
separate choices, so switching chats never moves the editor. The Versions menus
tag the on-screen chat's draft "This chat" instead, and the draft dock's Show
changes moves the sidebar to the chat's Work and draft.

Each assistant turn records its pinned `(workId, draftId)` when it is created.
Tool vocabulary, receipts, and turn-scoped link following read that recorded
`draftId`, so a later target change can't rewrite history after reload.

The target chip names the target (`Auto-apply` or `Draft N` / custom draft name),
never the pending draft count, and folds into overflow last so the writer sees
where the AI will write before sending. The dock waits for its draft list;
loading must not read as no pending changes.
