# An import

The writer drops a folder of Markdown files on a project. The files go up first; a server-owned
organizer then builds the whole tree in one step. "import" below is the server's `import` domain; the
browser side is the app's `import` feature, which calls through the client.

```mermaid
sequenceDiagram
  participant client
  participant server-routes as routes
  participant server-files-import as import
  participant storage
  participant file-intake
  participant context
  participant collab
  participant postgres
  client->>server-routes: POST /api/projects/:id/imports
  server-routes->>server-files-import: create the import and its entries
  client->>server-routes: POST .../files (batched multipart)
  server-routes->>server-files-import: receive the parts
  server-files-import->>storage: stage the bytes
  server-files-import->>postgres: last file received: set organizing
  server-files-import->>server-files-import: organizer wakes
  server-files-import->>file-intake: classify, make previews
  server-files-import->>server-files-import: plan the tree
  server-files-import->>collab: seed the texts in batches
  server-files-import->>postgres: reveal the tree, register ahead refs and mark done
  client->>server-routes: poll GET .../imports/:id
```

1. The [import coordinator](../app-library.md#import) outlives navigation.
2. Replay uses the original [import](../server-files.md#import) ID; it must not create a second import.
3. Read multipart bodies within the import limits.
4. Receiving the final bytes commits the move to organizing. Continue is only a re-pick.
5. Wakeups are hints; the durable job is authoritative.
6. Use the shared [file-intake](../server-files.md#file-intake) rules.
7. Bind links against the planned IDs, before placement exists.
8. Seed text in [collab](../server-documents.md#collab) while no placement makes it reachable.
9. Commit placement, waiting links and completion in one transaction ([import](../server-files.md#import)).
10. Keep polling until a terminal result.

State machines: [import (server)](../../../apps/server/server/domains/import/.context/state-machines.md), [import (app)](../../../apps/app/src/features/import/.context/state-machines.md), [context uploads](../../../apps/server/server/domains/context/uploads/.context/state-machines.md).
