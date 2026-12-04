# Server: documents

The domains that hold a writer's text and decide who may change it. When the model writes, the call resolves the path to a document in `context` (1), asks `file-policy` whether this chat may edit it (2), writes through `collab` under that grant (3), `collab` stores the edit in the document's Loro room with the call's command (4) and pushes it to the browsers that have the document open (5). A writer opening a document connects to `collab` over `/ws/loro`; the same `file-policy` check admits the connection. Back to the [server](server.md).

```mermaid
flowchart LR
  comments["comments<br/><small>writing threads and publish triage</small>"]:::domain
  collab["collab<br/><small>live Loro rooms, history, receipts</small>"]:::domain
  context["context<br/><small>context filesystem: live Space mounts, copy, uploads, links</small>"]:::domain
  file-policy["file-policy<br/><small>who may read or write a document</small>"]:::domain
  tree["tree<br/><small>the project tree: its list store and readers</small>"]:::domain
  conversation["conversation<br/><small>the model's tool calls</small>"]:::context
  workspace["workspace<br/><small>projects and Works</small>"]:::context
  files["files<br/><small>import and uploads</small>"]:::context
  browser["browser<br/><small>the writer's tab</small>"]:::context
  outputs["outputs<br/><small>published discussions</small>"]:::context
  postgres["postgres<br/><small>the one database</small>"]:::context
  objectstore["objectstore<br/><small>file bytes</small>"]:::context
  conversation -->|"1. resolves the path to a document"| context
  conversation -->|"2. asks if the chat may edit it"| file-policy
  conversation -->|"3. writes under that grant"| collab
  collab -->|"4. stores the edit with the call's command"| postgres
  collab -->|"certifies the Live comment index against the room and tree cut"| postgres
  collab -->|"5. pushes it to open rooms"| browser
  context -->|"wakes comment reads after sidecar saves"| browser
  browser -->|"opens a document"| collab
  browser -->|"reads and changes comments over HTTP"| comments
  conversation -->|"calls the comment tool"| comments
  comments -->|"checks the file and selected view"| file-policy
  comments -.->|"edits only comment files and passage link marks"| collab
  comments -->|"creates and restores comment placements"| tree
  comments -.->|"lists, reads, and resolves published comments"| outputs
  file-policy -->|"reads Work facts"| workspace
  context -->|"writes whole documents through the collab engine"| collab
  context -->|"reads live attachments and submits tree changes"| tree
  tree -->|"stores tree changes and settles waiting links"| postgres
  collab -->|"reads the tree"| tree
  file-policy -->|"reads the tree"| tree
  files -->|"writes an imported tree"| context
  context -->|"copies binary bytes"| objectstore
  context -->|"records document succession on extraction"| postgres
  note1["Every route, tool, live room and write asks file-policy before it touches a document. The built-in Critic, Continuity-checker and Reader-sim Agents may read documents but cannot edit them."]:::note
  note1 -.- file-policy
  note2["Addresses like manuscript/ and .meridian/scratch/ resolve to documents here. A bare path starts at the Space root; ~/spaces/&lt;alias&gt;/ opens a mounted Space; me is the viewer’s Personal Space."]:::note
  note2 -.- context
  note3["The tree sits below file-policy, collab and context: it imports none of them, so the three can read it without a cycle."]:::note
  note3 -.- tree
```

## comments

The same commands serve the editor and the model. Comment collaborators write through these commands, not through Loro rooms.

- Kind: domain
- Paths: `apps/server/server/domains/comments`
- Docs: [CONTEXT](../../apps/server/server/domains/comments/.context/CONTEXT.md)

## collab

Live documents: Loro rooms, their history, receipts and the inverses Undo applies, and the press of a Work's drafts.

A model batch and receipt commit together. A tab ack can precede save: on rejoin the tab resends what the room lost. Draft reply Undo can stage an inverse without changing Live. Account config stays Live.

- Kind: domain
- Paths: `apps/server/server/domains/collab`
- Docs: [CONTEXT](../../apps/server/server/domains/collab/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/collab/AGENTS.md)
- Opens: [Drafts: Apply, Discard, Undo](draft-review.md)

## context

Address parsing and formatting live in `packages/contracts/src/address.ts`. Bare paths resolve from the current Space root; `manuscript/` and `kb/` are starter folders, not mounts. Mounted Spaces use `~/spaces/<alias>/`, with `~/spaces/me/` reserved for the viewer’s Personal Space, and Scratch and chat uploads use `.meridian/scratch/` and `.meridian/uploads/`.

Mount access cannot exceed the mount mode and checks membership in both Spaces. Extract to Space commits copy, mount, succession and Trash together; resolves follow succession. Copy and Extract give each chapter’s owned comments new identities and remap the copied chapter’s anchors. Chat uploads are a read-only mount without tree nodes.

- Kind: domain
- Paths: `apps/server/server/domains/context`
- Docs: [CONTEXT](../../apps/server/server/domains/context/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/context/AGENTS.md)
- Machines: [document content](../../apps/server/server/domains/context/.context/state-machines.md), [context uploads](../../apps/server/server/domains/context/uploads/.context/state-machines.md)

## file-policy

The question every route, tool, room and write asks before touching a document.

Agent files are ordinary places: the destination grant and write mode still apply.

- Kind: domain
- Paths: `apps/server/server/domains/file-policy`
- Docs: [CONTEXT](../../apps/server/server/domains/file-policy/.context/CONTEXT.md)

## tree

The Space, account and Scratch trees on the server.

Persist the list and projected rows together. Settling waiting links holds the same owner key as registering them. A trashed chapter and its owned comments share one Trash entry. Pending Work changes hold Trash content even past its retention window. An absent owner is unknown and retryable; inaccessible is denied.

- Kind: domain
- Paths: `apps/server/server/domains/tree`
- Docs: [CONTEXT](../../apps/server/server/domains/tree/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/tree/AGENTS.md), [list store](../../apps/server/server/domains/tree/.context/tree-list-store.md)

## conversation

Chat turns and the model.

- Kind: context
- See: [conversation](server.md#conversation)

## workspace

Projects and Works.

- Kind: context
- See: [workspace](server.md#workspace)

## files

Import, export, uploads and bytes.

- Kind: context
- See: [files](server.md#files)

## browser

The writer's browser tab.

- Kind: context
- See: [browser](system.md#browser)

## outputs

Published release discussions.

- Kind: context
- See: [outputs](server-files.md#outputs)

## postgres

The one database.

- Kind: context
- See: [postgres](system.md#postgres)

## objectstore

Where file bytes live.

- Kind: context
- See: [objectstore](system.md#objectstore)
