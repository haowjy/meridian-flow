# Opening a document

The writer clicks a chapter in the sidebar. The tab takes its name and place from the list's replay, then connects to
the document's live room, which the server admits only after asking the file policy.

```mermaid
sequenceDiagram
  participant project
  participant editor
  participant core-editor
  participant core-tree-list
  participant core-transport
  participant server-routes as routes
  participant server-lib as lib
  participant file-policy
  participant collab
  participant postgres
  project->>editor: open the document in a pane
  editor->>core-editor: bind a document session
  core-tree-list-->>editor: where the document is now
  core-editor->>core-transport: connect the room
  core-transport->>server-routes: WebSocket upgrade on /ws/loro, JoinRequest
  server-routes->>server-lib: authenticate, use the composed gateway
  server-lib->>file-policy: may this account edit it?
  server-lib->>collab: load the room's state
  collab->>postgres: read the room's snapshot rows
  collab-->>core-transport: the document's state
  core-transport->>collab: the writer's edits
```

1. The [pane rules](../../../apps/app/src/features/project/.context/pane-state-machine.md) place sidebar opens in main and chat-side picks beside the chat.
2. Name and place come from list replay by document ID. An unresolved address can await the list.
3. An unknown owner during creation means wait and retry, not denied.
4. Admit at the authenticated [gateway](../server.md#lib).
5. A denied edit with read access gets a read-only room; see [file policy](../server-documents.md#file-policy).
6. Subscribe before catching up so changes meanwhile can follow the replay.
7. The Join establishes the shared version.
8. Ack is not durability; only the saved version makes a browser batch safe to drop ([invariants](../../invariants.md)).

State machines on this path: [editor core](../../../apps/app/src/core/editor/.context/state-machines.md), [editor](../../../apps/app/src/features/editor/.context/state-machines.md), [lib](../../../apps/server/server/lib/.context/state-machines.md).
