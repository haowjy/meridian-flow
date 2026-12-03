# Browser review and Undo

Four surfaces build the same server command. One account-wide owner links the resulting press to the places the writer can undo it.

- View: Browser state

```mermaid
flowchart LR
  subgraph starts["Four surfaces"]
    composer["Composer bar<br/><small>acts on the draft</small>"]:::module
    changes["Sidebar Changes<br/><small>acts on a Work or a row</small>"]:::module
    attached["Mounted Space Changes<br/><small>acts on this Space</small>"]:::module
    page-review["Document review<br/><small>acts on a chapter or block</small>"]:::module
  end
  controller["usePressCommands<br/><small>builds and settles the request</small>"]:::module
  press-request["Command driver<br/><small>queues and retries the request</small>"]:::module
  command-owner["DraftCommandOwner<br/><small>holds the tab's history and notices</small>"]:::module
  press-entry["PressEntry<br/><small>shares one Undo across controls</small>"]:::module
  editor-seat["Editor history<br/><small>puts typing and presses in order</small>"]:::module
  tree-seat["Tree history<br/><small>offers list-local Ctrl+Z</small>"]:::module
  notices["Notices<br/><small>show what went through</small>"]:::module
  composer -->|"1. submits a draft decision"| controller
  controller -->|"2. queues press"| press-request
  controller -->|"3. remembers the landed press"| press-entry
  changes -->|"submits a Work or row decision"| controller
  attached -->|"supplies a Space list"| controller
  page-review -->|"submits a chapter or block decision"| controller
  command-owner -.->|"keeps the entry in its set"| press-entry
  press-entry -.->|"ends the editor step"| editor-seat
  press-entry -.->|"seats one Undo callback"| tree-seat
  controller -->|"shows outcome and Undo"| notices
  %% at composer 0 0
  %% at changes 205 0
  %% at attached 0 103
  %% at page-review 205 103
  %% at controller 510 100
  %% at press-request 510 -65
  %% at command-owner 200 350
  %% at press-entry 510 275
  %% at editor-seat 810 235
  %% at tree-seat 810 415
  %% at notices 510 455
```

## composer

Applies or discards the chat's draft from the bar next to the composer.

`ProjectView` supplies the strip controller to `DraftDock`. Its draft press leaves `listId` unset, so it can act across eligible Spaces.

- Kind: module
- Paths: `apps/app/src/features/project/ProjectView.tsx`, `apps/app/src/features/chat/DraftDock.tsx`, `apps/app/src/features/chat/useDraftDock.ts`

## changes

Shows pending Changes for the picked Work or root chat.

`SourcesBody` supplies the controller. The header acts on the scope in view; `DraftFileRow` supplies a document's item and list. A scoped Changes surface acts on its own Space; an unscoped Work action can span lists.

- Kind: module
- Paths: `apps/app/src/features/project/shell/sidebar/SourcesBody.tsx`, `apps/app/src/features/project/shell/sidebar/ChangesSource.tsx`, `apps/app/src/features/draft-review/DraftFileRow.tsx`

## attached

Shows draft changes for one mounted Space.

`mounted-space-tree.tsx` creates another controller with the mounted list's ID and tree session. Its Changes controls use that Space's list.

- Kind: module
- Paths: `apps/app/src/features/project/shell/sidebar/mounted-space-tree.tsx`

## page-review

Shows the document alongside the Live text it differs from.

`DraftReviewProvider` binds the page controller. `ReviewBar` acts on the chapter; the editor margin acts on an individual change. The review bar uses React actions, while the editor extension builds and wires its own DOM buttons. The host address or stored pane slot holds review mode and the current change.

- Kind: module
- Paths: `apps/app/src/features/draft-review/DraftReviewProvider.tsx`, `apps/app/src/features/draft-review/ReviewBar.tsx`, `apps/app/src/core/editor/extensions/review-changes/ReviewChangesExtension.ts`
- Machines: [Review changes](../../apps/app/src/features/draft-review/.context/state-machines.md#review-changes)

## controller

Turns a review action into a server press and attaches its history.

`reviewPressAction` builds the request from the chosen scope and Space list. A document's list ID can be supplied explicitly; otherwise the server locates it. No review snapshot travels with the request. `usePressCommands` refreshes draft reads after settlement. It chooses where notices appear; the history module attaches editor and tree steps. Four instances own their own surface, list and tree context, but all use the same `DraftCommandOwner`.

- Kind: module
- Paths: `apps/app/src/features/draft-review/usePressCommands.ts`, `apps/app/src/client/query/press-commands.ts`
- Docs: [draft review](../../apps/app/src/features/draft-review/.context/draft-review.md)

## press-request

Queues the request behind earlier presses of the same drafts.

Each command holds a lane per draft. The driver's gate waits for scoped room acknowledgements from this tab before sending; the server does not wait for more typing. The driver retries with the same ID, then refreshes draft and Work reads before observing the result. The journal can still settle a press after a reload.

- Kind: module
- Paths: `apps/app/src/client/query/press-commands.ts`, `packages/command-driver`
- Machines: [A command that may have landed](../state-machines/command-that-may-have-landed.md)

## command-owner

Holds press entries and notices for the account.

The card reads its Redo command ID from the server and shares any local
entry with the editor and sidebar. After reload, the card can take back
that command without recreating the earlier tab's history.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/draft-command-owner.ts`
- Machines: [A press's Undo and a reply's Undo](../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo)

## press-entry

Shares a single `undo()` across the controls that take a press back.

The entry remembers the server press ID and coalesces calls while one Undo is out. A successful `unpress` ends the entry and drops its history steps together. If Undo never landed, the entry remains in force.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/press-history.ts`
- Machines: [A press's Undo](../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo)

## editor-seat

Puts the press into each relevant open editor's Undo history.

`EditorPressStep` is installed when the press starts, so Ctrl+Z undoes later typing first. Its Undo waits for the result and calls `PressEntry.undo()`. The step kept by the editor that took it back can redo by pressing again.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/press-history.ts`, `apps/app/src/core/editor/chrome/track-press.ts`

## tree-seat

Puts a `PressStep` on the relevant tree list's local Undo stack.

The controller's seat inserts the shared Undo callback when the press lands and drops it when the entry ends. The tree list's connection state is separate from this local history.

- Kind: module
- Paths: `apps/app/src/core/project-tree/tree-undo.ts`
- Machines: [List connection](../../apps/app/src/core/tree-list/.context/state-machines.md#list-connection)

## notices

Show the result on the surface that started the press.

A partial result names skipped Spaces. A reply's notice stays on its card,
even if nothing went through. For other presses, an all-skipped result shows
a brief failure pill. Notice and row Undo, card Redo, and editor or tree Undo share the entry, but render their controls separately.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/draft-notices.ts`, `apps/app/src/features/draft-review/CommandNotice.tsx`, `apps/app/src/features/draft-review/DraftFileRow.tsx`
