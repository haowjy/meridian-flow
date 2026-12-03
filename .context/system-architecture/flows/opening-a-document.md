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
  project->>editor: 1. open the document in a pane
  editor->>core-editor: 2. bind a document session
  core-tree-list-->>editor: 3. where the document is now
  core-editor->>core-transport: 4. connect the room
  core-transport->>server-routes: 5. WebSocket upgrade on /ws/loro, JoinRequest
  server-routes->>server-lib: 6. authenticate, use the composed gateway
  server-lib->>file-policy: 7. may this account edit it?
  server-lib->>collab: 8. load the room's state
  collab->>postgres: 9. read the room's snapshot rows
  collab-->>core-transport: 10. the document's state
  core-transport->>collab: 11. the writer's edits
```

1. **Open.** [project](../app.md#project) places the document: a click in the sidebar opens it in main, a pick from a chat's side pane opens it beside the chat ([pane rules](../../../apps/app/src/features/project/.context/pane-state-machine.md)). It describes it (`features/project/context/open-project-document.ts`) and mounts `ContextDocumentHost` through `DocumentHost`.
2. **Bind.** [editor](../app-documents.md#editor) asks [core-editor](../app-core.md#core-editor) for a document session from the session registry.
3. **Place.** [core-tree-list](../app-core.md#core-tree-list) holds the browser's copy of the project's list. The tab's name, path and type are the replay's for the document's id, so a rename elsewhere shows at once; an address the copy cannot place yet waits for the list to sync.
4. **Connect.** The session asks [core-transport](../app-core.md#core-transport) to join the room (`loro-room-transport.ts`).
5. **Upgrade.** The transport opens a WebSocket at `/ws/loro` with the `wos-session` cookie ([routes](../server.md#routes), `routes/ws/loro.ts`) and sends a `JoinRequest` for `live:<documentId>` with its room version and the client's schema version. Tree lists use the same socket; a list whose owner is still being created answers `document-unknown`, so the client waits and retries instead of treating the list as denied.
6. **Admit.** The route's `upgrade` authenticates the request (`lib/ws-upgrade-auth.ts`) and uses the authenticated app’s Loro gateway (`lib/loro-ws-handler.ts`, built in [composition](../server.md#lib)), which checks the join's auth, the room name and the schema version.
7. **Ask policy.** `admit` calls `fileAccess.authorize` for an `edit` grant on the document; a denied edit with read access gives a read-only room, anything else is a `JoinError` ([file-policy](../server-documents.md#file-policy)).
8. **Load.** The handler subscribes the socket to the room and asks `DocumentRooms.sync` on [collab](../server-documents.md#collab) for what the tab's version lacks.
9. **Read.** A room not yet loaded is built from its `document_snapshots` rows in [postgres](../system.md#postgres).
10. **Sync.** `JoinResponseOk` and the missing updates go to the tab, and the editor shows the live text.
11. **Edit.** The writer's keystrokes go up the same socket as Loro batches. Each is imported into the room and acknowledged at once; the room saves its rows within seconds and then tells the socket what it saved (a saved frame), which is what the browser's copy records as safe.

State machines on this path: [editor core](../../../apps/app/src/core/editor/.context/state-machines.md), [editor](../../../apps/app/src/features/editor/.context/state-machines.md), [lib](../../../apps/server/server/lib/.context/state-machines.md).
