# Server: documents

The domains that hold a writer's text and decide who may change it. When the model writes, the call resolves the path to a document in `context` (1), asks `file-policy` whether this chat may edit it (2), writes through `collab` under that grant (3), `collab` stores the edit in the document's Loro room with the call's command (4) and pushes it to the browsers that have the document open (5). A writer opening a document connects to `collab` over `/ws/loro`; the same `file-policy` check admits the connection. Back to the [server](server.md).

```mermaid
flowchart LR
  collab["collab<br/><small>live Loro rooms, history, receipts</small>"]:::domain
  context["context<br/><small>context filesystem: live Space mounts, copy, uploads, links</small>"]:::domain
  file-policy["file-policy<br/><small>who may read or write a document</small>"]:::domain
  tree["tree<br/><small>the project tree: its list store and readers</small>"]:::domain
  conversation["conversation<br/><small>the model's tool calls</small>"]:::context
  workspace["workspace<br/><small>projects and Works</small>"]:::context
  files["files<br/><small>import and uploads</small>"]:::context
  browser["browser<br/><small>the writer's tab</small>"]:::context
  postgres["postgres<br/><small>the one database</small>"]:::context
  objectstore["objectstore<br/><small>file bytes</small>"]:::context
  conversation -->|"1. resolves the path to a document"| context
  conversation -->|"2. asks if the chat may edit it"| file-policy
  conversation -->|"3. writes under that grant"| collab
  collab -->|"4. stores the edit with the call's command"| postgres
  collab -->|"5. pushes it to open rooms"| browser
  browser -->|"opens a document"| collab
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

## collab

Live documents: Loro rooms, their history, receipts and the inverses Undo applies, and the press of a Work's drafts.

Holds each document's Live text in a Loro room stored as `document_snapshots` rows (`DocumentRooms`), serves it on `/ws/loro` with presence, and cuts old history once a room's rows pass about 5 MB. Every read, write, seed, copy and derivation goes through the room. A model's write commits its batch and receipt in its command's transaction; a tab's batch is acked at once and stored within seconds, and after a server restart the tab resends what the room lost. A Draft chat can write in the current Space, editable attachments and Personal Space; each Space has its own draft list. Draft text changes use a fork room (`fork:<draft>:<document>`), over empty Live for a document created in the draft. Account config stays Live. A chat-bar press takes the write keys of the eligible Space lists together; a sidebar or file press names its list. A reply Undo in a draft can stage the inverse of an already-applied edit without changing Live.

- Kind: domain
- Paths: `apps/server/server/domains/collab`
- Docs: [CONTEXT](../../apps/server/server/domains/collab/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/collab/AGENTS.md)
- Opens: [Drafts: Apply, Discard, Undo](draft-review.md)

## context

Address parsing and formatting live in `packages/contracts/src/address.ts`. Bare paths resolve from the current Space root; `manuscript/` and `kb/` are starter folders, not mounts. Mounted Spaces use `~/spaces/<alias>/`, with `~/spaces/me/` reserved for the viewer’s Personal Space, and Scratch and chat uploads use `.meridian/scratch/` and `.meridian/uploads/`.

Attached Spaces use a tree node in the consuming Space and a `space_mounts` row for the target and mode. File policy checks membership in both Spaces and caps through-mount access at the mount mode.
Extract to Space commits the copy, mount, succession and original folder's
Trash record together. The context link resolver follows succession at read time.

Chat uploads are a flat, read-only mount over finalized intake rows, document content
and object storage. They have no tree nodes. The context domain also owns Copy and links. `skills://` exists for the model only. Writes to documents go through the collab engine. The model's tree commands (move, delete, restore, folders) are one command per tool call on the destination's tree list, submitted to `tree`; each resolves paths through the names the chat was shown and keeps a receipt for its Undo.

- Kind: domain
- Paths: `apps/server/server/domains/context`
- Docs: [CONTEXT](../../apps/server/server/domains/context/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/context/AGENTS.md)
- Machines: [document content](../../apps/server/server/domains/context/.context/state-machines.md), [context uploads](../../apps/server/server/domains/context/uploads/.context/state-machines.md)

## file-policy

The question every route, tool, room and write asks before touching a document.

Answers who may read or write a document using Space membership, personal Home ownership, and chat visibility. A route asks `requireFileGrant` before a read and wraps a write in `withEditGrants`. A file of an Agents level is an ordinary place: its setting decides whether an AI's write lands live or as a draft.

- Kind: domain
- Paths: `apps/server/server/domains/file-policy`
- Docs: [CONTEXT](../../apps/server/server/domains/file-policy/.context/CONTEXT.md)

## tree

The Space, account and Scratch trees on the server.

Each list of tree records is a separate Loro document stored as one `document_snapshots` row, its rows written in the same transaction (the tree list store), and synced to clients in its room on `/ws/loro`. The store settles waiting links against the new Live paths, under the same owner key that covers a link's registration. The readers (`TreeView`, addresses, pending documents, retention holds) compose those rows; Trash entries for a view are read from the same list. Retention releases their content after the window, or earlier for entries the writer confirmed with Delete all. Pending Work changes hold the affected entries in either case.

A missing owner row (Space, Work or chat, including lineage Scratch) returns `unknown`, so an early Join retries. An existing owner that the account cannot access returns `denied`.

- Kind: domain
- Paths: `apps/server/server/domains/tree`
- Docs: [CONTEXT](../../apps/server/server/domains/tree/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/tree/AGENTS.md), [list store](../../apps/server/server/domains/tree/.context/tree-list-store.md)

## conversation

Chat turns and the model.

The group of `runtime`, `threads`, `notices` and `packages`.

- Kind: context
- See: [conversation](server.md#conversation)

## workspace

Projects and Works.

The group of `projects` and `recent-documents`.

- Kind: context
- See: [workspace](server.md#workspace)

## files

Import, export, uploads and bytes.

The group of `import`, `export`, `outputs`, `file-intake` and `storage`.

- Kind: context
- See: [files](server.md#files)

## browser

The writer's browser tab.

Holds the HTTP client, the thread socket and the Loro socket.

- Kind: context
- See: [browser](system.md#browser)

## postgres

The one database.

Every domain's tables.

- Kind: context
- See: [postgres](system.md#postgres)

## objectstore

Where file bytes live.

Behind `ObjectStorePort`.

- Kind: context
- See: [objectstore](system.md#objectstore)
