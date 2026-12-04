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
  notices["Notices<br/><small>show what went through</small>"]:::module
  composer -->|"1. submits a draft decision"| controller
  controller -->|"2. queues press"| press-request
  controller -->|"3. remembers the landed press"| press-entry
  changes -->|"submits a Work or row decision"| controller
  attached -->|"supplies a Space list"| controller
  page-review -->|"submits a chapter or block decision"| controller
  command-owner -.->|"keeps the entry in its set"| press-entry
  press-entry -.->|"ends the editor step"| editor-seat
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
  %% at notices 510 455
```

## composer

Applies or discards the chat's draft from the bar next to the composer.

No list ID: can act across eligible Spaces.

- Kind: module
- Paths: `apps/app/src/features/project/ProjectView.tsx`, `apps/app/src/features/chat/DraftDock.tsx`, `apps/app/src/features/chat/useDraftDock.ts`

## changes

Shows pending Changes for the picked Work or root chat.

A scoped surface acts on its own Space; an unscoped Work action can span lists.

- Kind: module
- Paths: `apps/app/src/features/project/shell/sidebar/SourcesBody.tsx`, `apps/app/src/features/project/shell/sidebar/ChangesSource.tsx`, `apps/app/src/features/draft-review/DraftFileRow.tsx`

## attached

Shows draft changes for one mounted Space.

- Kind: module
- Paths: `apps/app/src/features/project/shell/sidebar/mounted-space-tree.tsx`

## page-review

Shows the document alongside the Live text it differs from.

Opening a draft pins the page without switching the sidebar.

- Kind: module
- Paths: `apps/app/src/features/draft-review/DraftReviewProvider.tsx`, `apps/app/src/features/draft-review/ReviewBar.tsx`, `apps/app/src/core/editor/extensions/review-changes/ReviewChangesExtension.ts`
- Machines: [Review changes](../../apps/app/src/features/draft-review/.context/state-machines.md#review-changes), [Sidebar version](../../apps/app/src/features/project/.context/tree-version-state-machine.md)

## controller

Turns a review action into a server press and attaches its history.

No review snapshot is sent. Surfaces own their context and share the account command owner.

- Kind: module
- Paths: `apps/app/src/features/draft-review/usePressCommands.ts`, `apps/app/src/client/query/press-commands.ts`
- Docs: [draft review](../../apps/app/src/features/draft-review/.context/draft-review.md)

## press-request

Queues the request behind earlier presses of the same drafts.

Use a lane per draft, wait for this tab’s scoped acknowledgements, and replay the same ID after reload. The server does not wait for more typing.

- Kind: module
- Paths: `apps/app/src/client/query/press-commands.ts`, `packages/command-driver`
- Machines: [A command that may have landed](../state-machines/command-that-may-have-landed.md)

## command-owner

Holds press entries and notices for the account.

Card Redo can work after reload without reconstructing the old editor history.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/draft-command-owner.ts`
- Machines: [A press's Undo and a reply's Undo](../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo)

## press-entry

Shares a single `undo()` across the controls that take a press back.

Coalesce overlapping Undo calls. An Undo that never landed leaves the entry in force.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/press-history.ts`
- Machines: [A press's Undo](../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo)

## editor-seat

Puts the press into each relevant open editor's Undo history.

Install the step at press start so Ctrl+Z undoes later typing first.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/press-history.ts`, `apps/app/src/core/editor/chrome/track-press.ts`

## notices

Show the result on the surface that started the press.

Pending rows never carry the press’s Undo. A reply keeps its result on its card even when all Spaces were skipped.

- Kind: module
- Paths: `apps/app/src/client/draft-commands/draft-notices.ts`, `apps/app/src/features/draft-review/CommandNotice.tsx`, `apps/app/src/features/project/shell/sidebar/ChangesSource.tsx`
