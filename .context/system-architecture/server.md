# Server

One Nitro process. Its 19 domains are grouped by the writer work they serve, and a group opens a
page of its domains. Follow the numbers for one chat turn: the message arrives (1), a route admits
it (2), conversation asks the model for a reply (3), the model's tool calls read and edit documents
(4), the edit is saved in Postgres (5), and the reply (6) and the edit (7) stream back to the
browser. Step by step: [a message becomes an edit](flows/message-becomes-edit.md). Imports that
break the written rules are on [dependencies](dependencies.md).

```mermaid
flowchart LR
  browser["browser<br/><small>the writer's tab</small>"]:::context
  routes["routes<br/><small>front door: authenticates, calls a domain</small>"]:::module
  lib["lib<br/><small>builds every domain and hands it to the routes</small>"]:::module
  conversation["conversation<br/><small>chat turns and the model</small>"]:::group
  documents["documents<br/><small>live documents, drafts, who may edit</small>"]:::group
  workspace["workspace<br/><small>Space membership, Works, what was open</small>"]:::group
  files["files<br/><small>import, export, outputs, uploads, bytes</small>"]:::group
  account["account<br/><small>credits, settings, safe logging</small>"]:::group
  test-support["test-support<br/><small>shared fixtures for server tests</small>"]:::module
  models["models<br/><small>the AI providers</small>"]:::context
  postgres["postgres<br/><small>the one database</small>"]:::context
  objectstore["objectstore<br/><small>file bytes</small>"]:::context
  browser -->|"1. sends the message"| routes
  routes -->|"2. admits it and wakes the run"| conversation
  conversation -->|"3. asks for a reply"| models
  conversation -->|"4. reads and edits documents for the model"| documents
  documents -->|"5. saves the edit"| postgres
  conversation -->|"6. streams the reply"| browser
  documents -->|"7. pushes the edit to open documents"| browser
  routes -->|"takes the composed domains from"| lib
  conversation -->|"reads the chat's Work"| workspace
  conversation -->|"charges credits"| account
  workspace -->|"archives and deletes a Work's documents"| documents
  files -->|"writes an imported tree"| documents
  files -->|"stores and reads bytes"| objectstore
  note1["The routes get every domain from lib. By the written rule no domain imports lib, and nothing breaks it."]:::note
  note1 -.- lib
  note2["A Work is one task's editing context in a project: it groups chats and owns shared drafts. That is why conversation and documents both ask workspace."]:::note
  note2 -.- workspace
```

## conversation

Chat turns: admitting a message, the run with the model, the saved thread.

- Kind: group
- Opens: [Conversation](server-conversation.md)

## documents

The writer's documents: live Loro rooms, drafts, the context filesystem and who may edit what.

- Kind: group
- Opens: [Documents](server-documents.md)

## workspace

Spaces and Works: membership, invites, Works, and what the writer had open.

- Kind: group
- Opens: [Workspace](server-workspace.md)

## files

Bytes in and out, and published releases: import, export, outputs, uploads and the object store.

- Kind: group
- Opens: [Files](server-files.md)

## account

What belongs to the account and the operator: credits, settings, and the safe event stream.

- Kind: group
- Opens: [Account](server-account.md)

## routes

The front door: Nitro file routes, startup and request observability.

A built server exits on boot failure. Routes use shared wire contracts and ask file policy before touching documents.

- Kind: module
- Paths: `apps/server/server/routes`, `apps/server/server/plugins`
- Docs: [server CONTEXT](../../apps/server/.context/CONTEXT.md), [server AGENTS](../../apps/server/AGENTS.md)

## lib

The composition root: builds every domain into `AppServices` and gives it to the routes.

Only composition imports domain adapters. Shutdown drains admitted tree work before collab saves rooms. Document writes and tree reveal use the same [write keys](../../apps/server/server/shared/.context/write-keys.md) for waiting links.

- Kind: module
- Paths: `apps/server/server/lib`, `apps/server/server/shared`
- Docs: [lib CONTEXT](../../apps/server/server/lib/.context/CONTEXT.md)
- Machines: [lib](../../apps/server/server/lib/.context/state-machines.md), [lib/model-tools](../../apps/server/server/lib/model-tools/.context/state-machines.md)

## test-support

Shared fixtures for server tests: composed runtimes, test data and database isolation.

- Kind: module
- Paths: `apps/server/server/test-support`
- Docs: [server test support](../../apps/server/server/test-support/AGENTS.md)

## browser

The writer's browser tab.

- Kind: context
- See: [browser](system.md#browser)

## models

The model providers.

- Kind: context
- See: [models](system.md#models)

## postgres

The one database.

- Kind: context
- See: [postgres](system.md#postgres)

## objectstore

Where file bytes live.

- Kind: context
- See: [objectstore](system.md#objectstore)
