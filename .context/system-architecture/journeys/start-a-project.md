# Start a project

A new writer signs in, creates a Space, imports a manuscript, opens a chapter and writes.

## Sign in

Does: Signs in from the app or landing page.

Sees: A name typed on the landing page is carried into new Space creation.

- Map: [www](../system.md#www), [app](../system.md#app), [workos](../system.md#workos)

## Arrive in a new account

Does: Makes the first authenticated request.

Sees: The welcome at `/welcome`: five questions, an optional upload, then their idea. Start makes their first Space and opens its first chat. A writer who already has a Space (an invite, a Space made from the landing page) sees the library instead.

- Map: [server](../system.md#server), [projects](../server-workspace.md#projects), [home](../app-library.md#home)
- Machines: [Work archive and delete](../../../apps/server/server/domains/projects/.context/state-machines.md)

## Create a Space

Does: Creates a Space.

Sees: It opens before the server answers; any failure stays on that pending Space.

- Map: [creation](../app-library.md#creation), [client](../app.md#client), [projects](../server-workspace.md#projects)
- Machines: [Command driver](../../../packages/command-driver/.context/state-machines.md)

## Open the import menu

Does: Chooses Folder or Files from Import.

Sees: The picker opens at once.

- Map: [project](../app.md#project), [import](../app-library.md#import)

## Watch the import run

Does: Keeps working while import runs.

Sees: Navigation doesn’t cancel it. The whole import appears in the tree at once.

- Map: [import (app)](../app-library.md#import), [import (server)](../server-files.md#import), [context](../server-documents.md#context), [objectstore](../system.md#objectstore), [An import](../flows/an-import.md)
- Machines: [Import and import entry](../../../apps/server/server/domains/import/.context/state-machines.md), [Import creation and upload phase](../../../apps/app/src/features/import/.context/state-machines.md)

## Open a chapter

Does: Clicks a chapter in Space files.

Sees: It opens in main with chat available beside it.

- Map: [project](../app.md#project), [core-tree-list](../app-core.md#core-tree-list), [context](../server-documents.md#context), [Opening a document](../flows/opening-a-document.md)
- Machines: [Live document binding](../../../apps/app/src/features/project/context/.context/state-machines.md), [List connection](../../../apps/app/src/core/tree-list/.context/state-machines.md)

## Write

Does: Types in the document.

Sees: Offline typing stays local and syncs after reconnect. Model and writer edits merge.

- Map: [browser](../system.md#browser), [core-editor](../app-core.md#core-editor), [core-transport](../app-core.md#core-transport), [collab](../server-documents.md#collab)
- Machines: [Document session status](../../../apps/app/src/core/editor/.context/state-machines.md), [Sync pill outage phase](../../../apps/app/src/features/editor/.context/state-machines.md)
