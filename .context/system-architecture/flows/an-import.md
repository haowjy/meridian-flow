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
  participant objectstore
  participant file-intake
  participant context
  participant collab
  participant postgres
  client->>server-routes: 1. POST /api/projects/:id/imports
  server-routes->>server-files-import: 2. create the import and its entries
  client->>server-routes: 3. POST .../files/start (request signed PUTs)
  server-routes->>server-files-import: 4. sign staging PUTs
  client->>objectstore: 5. PUT bytes directly to staging keys
  client->>server-routes: 6. POST .../files (receipt batch)
  server-routes->>server-files-import: 7. receipt batch via file-intake (verify, sniff, seal, preview)
  server-files-import->>storage: 8. seal staging -> final with sniffed type, delete staging keys
  server-files-import->>postgres: 9. last file received: set organizing
  server-files-import->>server-files-import: 10. organizer wakes
  server-files-import->>file-intake: 11. convert .docx and preview extracted images
  server-files-import->>server-files-import: 12. plan the tree
  server-files-import->>collab: 13. seed the texts in batches
  server-files-import->>postgres: 14. reveal the tree, register ahead refs and mark done
  client->>server-routes: 15. poll GET .../imports/:id
```

1. The [import coordinator](../app-library.md#import) outlives navigation.
2. Replay uses the original [import](../server-files.md#import) ID; it must not create a second import.
3. Each batch asks the server for short-lived signed PUT URLs before sending bytes; already-received and oversize entries skip PUT.
4. Staging keys are scoped to the import and entry so abandoned uploads can be swept.
5. The browser uploads file bytes directly to [objectstore](../system.md#objectstore) without passing through the app server.
6. After the batch's PUTs complete, the browser receipts the stored keys and SHA-256 digests with the server.
7. Receipting runs [file-intake](../server-files.md#file-intake) (`ingestStoredObject`) to check size, sniff MIME from the head, decode tracked text within the size fence, measure image dimensions, generate WebP previews, and record immutable per-file receipts.
8. Sealing staging into a fresh server-owned key via [storage](../server-files.md#storage) with `ifMatch` and the sniffed `Content-Type` prevents a late or replayed PUT from altering receipted bytes.
9. Receiving the final bytes commits the move to organizing. Continue is only a re-pick.
10. Wakeups are hints; the durable job is authoritative.
11. Convert `.docx` files into Markdown and generate previews for their extracted images via [file-intake](../server-files.md#file-intake).
12. Bind links against the planned IDs, before placement exists.
13. Seed text in [collab](../server-documents.md#collab) while no placement makes it reachable.
14. Commit placement, waiting links and completion in one transaction so the writer never sees a partial tree ([import](../server-files.md#import)).
15. Keep polling until a terminal result.

State machines: [import (server)](../../../apps/server/server/domains/import/.context/state-machines.md), [import (app)](../../../apps/app/src/features/import/.context/state-machines.md), [context uploads](../../../apps/server/server/domains/context/uploads/.context/state-machines.md).
