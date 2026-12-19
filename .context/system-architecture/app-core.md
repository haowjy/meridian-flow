# App: core

What the features stand on. Back to the [app](app.md).

```mermaid
flowchart LR
  core-editor["core-editor<br/><small>the editor schema and document sessions</small>"]:::module
  core-transport["core-transport<br/><small>the Loro socket and connectivity</small>"]:::module
  core-local-copy["core-local-copy<br/><small>a room's stored copy and its other-tabs channel</small>"]:::module
  core-tree-list["core-tree-list<br/><small>the browser's copy of the project tree's list</small>"]:::module
  core-project-tree["core-project-tree<br/><small>the tree's rows, sidebar Undo and bounced records</small>"]:::module
  core-uploads["core-uploads<br/><small>the upload store</small>"]:::module
  core-completion["core-completion<br/><small>what a suggestion menu offers</small>"]:::module
  core-prose-check["core-prose-check<br/><small>browser MELD detector, worker, cache and scheduler</small>"]:::module
  core-telemetry["core-telemetry<br/><small>batched client telemetry sender</small>"]:::module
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
  documents -->|"checks open prose with"| core-prose-check
  core-telemetry -->|"posts batches to /api/m/e on"| server
  %% at documents 0 170
  %% at core-editor 310 170
  %% at core-transport 675 170
  %% at server 1000 170
  %% at core-completion 0 0
  %% at core-uploads 0 365
  %% at core-prose-check 0 555
  %% at core-project-tree 675 555
  %% at core-tree-list 675 365
  %% at core-local-copy 310 365
  %% at core-telemetry 1000 365
```

## core-editor

The TipTap schema and the Loro document session.

The app schema must mirror the shared ProseMirror schema.

- Kind: module
- Paths: `apps/app/src/core/editor`, `apps/app/src/core/properties`
- Docs: [CONTEXT](../../apps/app/src/core/editor/.context/CONTEXT.md), [AGENTS](../../apps/app/src/core/editor/AGENTS.md)
- Machines: [editor core](../../apps/app/src/core/editor/.context/state-machines.md)

## core-transport

The document transport on `loro-protocol` (`/ws/loro`: Join, batches, acks, presence), connectivity hints and the wire taps the debug overlay reads.

Retry an unknown room (including Scratch before chat creation); a permission denial is final.

- Kind: module
- Paths: `apps/app/src/core/transport`
- Docs: [CONTEXT](../../apps/app/src/core/transport/.context/CONTEXT.md), [AGENTS](../../apps/app/src/core/transport/AGENTS.md)
- Machines: [room connection](../../apps/app/src/core/transport/.context/state-machines.md)

## core-local-copy

The browser's stored copy of one room, shared by document sessions and the tree list.

Document and tree sessions share persistence and cross-tab delivery, not how a batch is imported.

- Kind: module
- Paths: `apps/app/src/core/local-copy`
- Docs: [AGENTS](../../apps/app/src/core/local-copy/AGENTS.md)

## core-tree-list

The browser’s tree-list replicas.

The sidebar version applies to Space, attachment and Personal Space lists, not Scratch or account config.

- Kind: module
- Paths: `apps/app/src/core/tree-list`
- Docs: [AGENTS](../../apps/app/src/core/tree-list/AGENTS.md)
- Machines: [tree list](../../apps/app/src/core/tree-list/.context/state-machines.md)

## core-project-tree

The tree the screens read: rows with paths and addresses, sidebar Undo, and the records the server bounced.

Placement has one source: list replay. Sidebar Undo uses the focused list, not the editor; for deletion and Trash rules see [Undo](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/undo.md).

- Kind: module
- Paths: `apps/app/src/core/project-tree`

## core-uploads

The upload store.

- Kind: module
- Paths: `apps/app/src/core/uploads`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)
- Machines: [upload store](../../apps/app/src/core/uploads/.context/state-machines.md)

## core-completion

What a suggestion menu offers, without drawing it.

Keep it headless so the editor and composer share it.

- Kind: module
- Paths: `apps/app/src/core/completion`
- Docs: [CONTEXT](../../apps/app/src/core/completion/.context/CONTEXT.md), [AGENTS](../../apps/app/src/core/completion/AGENTS.md)

## core-prose-check

Browser-only local MELD AI detector: device eligibility check, streaming download and Cache API storage, content-addressed IndexedDB score cache, WebGPU/DIP-WASM Web Worker lifecycle, and active-document scoring scheduler.

Only `index.ts` crosses into the editor UI.

- Kind: module
- Paths: `apps/app/src/core/prose-check`
- Docs: [CONTEXT](../../apps/app/src/core/prose-check/.context/CONTEXT.md)
- Machines: [local detector](../../apps/app/src/core/prose-check/.context/state-machines.md)

## core-telemetry

Batched, account-scoped client product telemetry sender posting allowlisted non-text events to `/api/m/e`.

Respects the writer's `telemetryEnabled` preference and drops events locally when opted out.

- Kind: module
- Paths: `apps/app/src/core/telemetry`

## documents

Editor and draft review.

- Kind: context
- See: [documents](app.md#documents)

## server

The server.

- Kind: context
- See: [server](system.md#server)
