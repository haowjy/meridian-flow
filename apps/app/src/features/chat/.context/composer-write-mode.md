# Composer write mode

## Binding

`ProjectView` resolves the displayed thread's Work once and passes it to `ChatScreen`,
which hands it to `ChatView` and the chat's navigation provider, so the dock and the
composer controls share one binding. The review surface is document-host scoped, not
chat-wide (`DraftReviewBoundary` in `features/draft-review/DraftReviewProvider.tsx`,
mounted by `features/project/DocumentReview.tsx`). Project chat always has a Work, named or No Work,
looked up from `snapshot.noWork` rather than `works.find`. There is no
first/default-Work fallback.

Only the writer rebinds, through `ComposerWorkControl`; Work management, navigation
and the model's `work switch` never call this path
([rule](../../../../../server/server/domains/runtime/.context/tools.md#permissions)).
The Work picker closes on selection and can reopen at once, even if the move
has not answered. Each pick puts its Work ID into the project thread list and
snapshot together, even if the Works catalog has no title for it. The composer
reads the chat's binding, and the sidebar regroups its row without changing the
saved sidebar Work. The server's next read settles the binding and any carried
draft. See [the binding lifecycle](state-machines.md#composer-work-binding).

The toolbar's placement and focus are in the
[composer-toolbar contracts](../composer/toolbar/.context/CONTEXT.md).

## The value and the switch

In an existing chat the value is the record's mode, else
`thread.effectiveAiWriteMode` from the project thread list, else the Work's default,
with the switch view's intents laid over it. `effectiveAiWriteMode` is the queued
switch's mode, so a reload shows a pending switch before the snapshot lands. A
choice dispatches a `write_mode` control through the chat's submission journal,
posted in order with the messages around it. In the new-chat composer, `aiWriteMode`
is sent with the first message only if the writer picked a mode or a Work there.
The composer shows the opening Work's default until then; picking a Work keeps the
mode on screen and makes it the pick, so a Work pick here never changes the mode shown.
The composer's choices do not change the sidebar's Work or Live/Draft choice. The sidebar
only reads the saved Work default when the writer picks that Work in the sidebar.

Each assistant turn records the chat's write mode when it is created. Tool
vocabulary and receipts read that recorded mode, so a later switch can't rewrite
history after reload.

The switch view reads the chat's run-state slice; the mechanics are in the headers
of `run-state-slice.ts`, `run-state-view.ts` and `fold-switches.ts`. What shapes
callers:

- The first record is always a snapshot. A frame or answer before it extends
  nothing, so a failed first load shows no rows and announces nothing.
- An unanswered intent is laid over the record even if the record already includes
  it; the answer's record version bounds the effect.
- One reducer decides what is news. A pending switch learned from a live frame or
  answer after the first record is announced once; a snapshot, a replayed frame and
  the apply are silent.
- One view host per chat per tab. The desktop shell moves a single `ChatSurface`
  between main and the side, and a dev-only registry in `useSwitchView` warns when a
  second view mounts.

A pending switch reads "Switch to … queued" only when its record item's
`deliveryState` is `waiting`; `awaiting_run` reads "Switched to …", because the next
run applies it. It sits at the transcript tail, except that an `awaiting_run` switch
goes before a Retry's stand-in, where its turn lands (`controlSlot`). An applied
switch's `write_mode.switched` frame carries its anchor; if the anchor isn't in the
transcript the turn is held out and the subscriber's gap-only refresh brings both.

No client path writes a write mode into a cache. Queue, cancel and `switched` events
invalidate the Works query and project thread lists instead, and `useSwitchView`
does the same when another tab changes the record's `write_mode` item ids.

The mode chip says the mode ("Draft" or "Auto-apply") and nothing else, on every
composer. It once read "Drafts (3)" when drafts waited, and writers read the count as
the mode. What waits is shown by the draft dock (this chat's draft) and, in draft mode
with two or more drafts, the toolbar's "Writes into" control naming the draft this chat
writes into (`ChatDraftControl`). The chip is the last control to fold into the toolbar's
overflow, because the writer must see how the AI will write before sending. The dock
shows nothing until its draft's list is read, so loading never reads as nothing pending.

## Placeholder and sizing

`selectPagePlaceholders()` advances localStorage once per page load, and re-renders
don't consume another entry. `useSyncExternalStore` supplies a stable first
descriptor during SSR.

The Chat landing and chat detail keep different radius and input-height geometry
because the landing entry is not the chat footer. Don't flatten them for shared
code, or add a landing-only shadow.

The base `Textarea` applies `field-sizing-content`, but Composer's JavaScript resize
loop needs `field-sizing: fixed`. Keep that override inline: Tailwind merge doesn't
reliably deduplicate `field-sizing-*`.
