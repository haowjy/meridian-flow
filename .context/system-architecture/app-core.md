# App: core

What the features stand on. A document session is opened by the editor core (1); it asks the transport to connect the Loro socket (2); the server's updates arrive on it (3) and the transport reports sync status back to the session (4). The browser's copy of the project's tree list is read by every screen that shows a name or a place. Back to the [app](app.md).

```mermaid
flowchart LR
  core-editor["core-editor<br/><small>the editor schema and document sessions</small>"]:::module
  core-transport["core-transport<br/><small>the Loro socket and connectivity</small>"]:::module
  core-local-copy["core-local-copy<br/><small>a room's stored copy and its other-tabs channel</small>"]:::module
  core-tree-list["core-tree-list<br/><small>the browser's copy of the project tree's list</small>"]:::module
  core-project-tree["core-project-tree<br/><small>the tree's rows, sidebar Undo and bounced records</small>"]:::module
  core-uploads["core-uploads<br/><small>the upload store</small>"]:::module
  core-completion["core-completion<br/><small>what a suggestion menu offers</small>"]:::module
  documents["documents<br/><small>editor and draft review</small>"]:::context
  server["server<br/><small>the document socket</small>"]:::context
  documents -->|"1. opens a document session"| core-editor
  core-editor -->|"2. asks the transport to connect"| core-transport
  core-transport -->|"connects to the server"| server
  server -->|"3. sends updates"| core-transport
  core-transport -.->|"4. reports status to the session subscriber"| core-editor
  core-tree-list -->|"connects the list's room on"| server
  core-editor -->|"stores a document's copy in"| core-local-copy
  core-tree-list -->|"stores the list's copy in"| core-local-copy
  core-project-tree -.->|"takes a TreeListSession from the caller"| core-tree-list
  core-editor -->|"tracks uploads in"| core-uploads
  core-editor -->|"offers suggestions from"| core-completion
  %% at documents 0 170
  %% at core-editor 310 170
  %% at core-transport 675 170
  %% at server 1000 170
  %% at core-completion 0 0
  %% at core-uploads 0 365
  %% at core-project-tree 675 555
  %% at core-tree-list 675 365
  %% at core-local-copy 310 365
```

## core-editor

The TipTap schema and the Loro document session.

`createEditorExtensions()` is the one way to build the extensions. The schema mirrors `@meridian/prosemirror-schema`, and a test compares the two.

- Kind: module
- Paths: `apps/app/src/core/editor`
- Docs: [CONTEXT](../../apps/app/src/core/editor/.context/CONTEXT.md), [AGENTS](../../apps/app/src/core/editor/AGENTS.md)
- Machines: [editor core](../../apps/app/src/core/editor/.context/state-machines.md)

## core-transport

The document transport on `loro-protocol` (`/ws/loro`: Join, batches, acks, presence), connectivity hints and the wire taps the debug overlay reads.

A `document-unknown` Join retries with backoff, including Scratch before a new chat lands. A permission denial is final. The thread socket is not here: it is `@meridian/thread-client`, wired in `client`.

- Kind: module
- Paths: `apps/app/src/core/transport`
- Docs: [CONTEXT](../../apps/app/src/core/transport/.context/CONTEXT.md), [AGENTS](../../apps/app/src/core/transport/AGENTS.md)
- Machines: [room connection](../../apps/app/src/core/transport/.context/state-machines.md)

## core-local-copy

The browser's stored copy of one room, shared by document sessions and the tree list.

`LocalRoomCopy` owns the IndexedDB store (a snapshot and a log of batches, compacted every 200), the `BroadcastChannel` that carries a tab's batches to the other tabs, and the `copy` port the transport joins with. Each session keeps what it does with an imported batch.

- Kind: module
- Paths: `apps/app/src/core/local-copy`
- Docs: [AGENTS](../../apps/app/src/core/local-copy/AGENTS.md)

## core-tree-list

The browser's copies of Space, account and Scratch lists, beside the document sessions.

A Loro document stored in IndexedDB and joined to the list's room on `/ws/loro` by each tab, with a sync status. Each tree name and place is read from its own replay. The sidebar's Live/Draft toggle selects the draft lists of the Space, its attachments and Personal Space; it does not switch Scratch or account config. The screens read placement through [core-project-tree](#core-project-tree).

- Kind: module
- Paths: `apps/app/src/core/tree-list`
- Docs: [AGENTS](../../apps/app/src/core/tree-list/AGENTS.md)
- Machines: [tree list](../../apps/app/src/core/tree-list/.context/state-machines.md)

## core-project-tree

The tree the screens read: rows with paths and addresses, sidebar Undo, and the records the server bounced.

Placement is read from the list's replay here, so a rename, a move or a delete shows in the tree, the tabs, the identity bar and the pickers at once. Each list copy keeps its own Undo stack. With focus in the sidebar, ⌘Z/Ctrl+Z uses that stack for the view on screen, not the editor’s history. Tree edits do not put Undo on a row: a struck-through row shows what was deleted, and an edit the server stamped `dropped` explains itself on its row. A page delete notice says what went to Trash without Undo. Restore takes the item out of Trash and adds no Undo to either surface.

- Kind: module
- Paths: `apps/app/src/core/project-tree`

## core-uploads

The upload store.

Tracks files being uploaded.

- Kind: module
- Paths: `apps/app/src/core/uploads`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)
- Machines: [upload store](../../apps/app/src/core/uploads/.context/state-machines.md)

## core-completion

What a suggestion menu offers, without drawing it.

The menu's state and the browser that completes a reference to a document. It draws nothing, so the composer and the editor both use it.

- Kind: module
- Paths: `apps/app/src/core/completion`
- Docs: [CONTEXT](../../apps/app/src/core/completion/.context/CONTEXT.md), [AGENTS](../../apps/app/src/core/completion/AGENTS.md)

## documents

Editor and draft review.

The group of `editor`, `draft-review` and `links`.

- Kind: context
- See: [documents](app.md#documents)

## server

The server.

HTTP, the thread socket and the document socket.

- Kind: context
- See: [server](system.md#server)
