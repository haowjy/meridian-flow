# App

`apps/app/src`: the web app. Follow the numbers for one chat turn: a route mounts the workspace (1),
which shows the chat (2). The chat sends the message (3) through the client, which posts it and
listens on the thread socket (4). The server streams the reply back (5) and the chat draws it from
the thread store (6). When the model edits a document, the edit arrives over the Loro socket (7) and
the editor shows it (8). No dependency rule is written for these layers, so read an arrow as
"uses". The server's side: [a message becomes an edit](flows/message-becomes-edit.md).

```mermaid
flowchart LR
  routes["routes<br/><small>pages: each URL mounts a screen</small>"]:::module
  project["project<br/><small>the workspace: main and side panes, tabs, Works</small>"]:::feature
  conversation["conversation<br/><small>chat and the Agent picker</small>"]:::group
  documents["documents<br/><small>the editor, draft review, links</small>"]:::group
  library["library<br/><small>Spaces list, outputs, import, export, account</small>"]:::group
  debug["debug<br/><small>the debug overlay</small>"]:::feature
  client["client<br/><small>talks to the server: HTTP, queries, thread store, the account</small>"]:::module
  core["core<br/><small>document sessions, sockets, the tree list</small>"]:::group
  shared["shared<br/><small>shared UI, helpers, rich text</small>"]:::group
  server["server<br/><small>HTTP and the two sockets</small>"]:::context
  routes -->|"1. mounts the workspace"| project
  project -->|"2. shows the chat and the composer"| conversation
  conversation -->|"3. sends the message"| client
  client -->|"4. posts it, subscribes to the thread socket"| server
  server -->|"5. streams the reply events"| client
  conversation -->|"6. draws the events from the thread store"| client
  server -->|"7. sends the model's edit over the Loro socket"| core
  documents -->|"8. shows the change from the editor session"| core
  project -->|"opens documents in main's tabs or beside a chat"| documents
  routes -->|"mounts the project list and the pages around it"| library
  conversation -->|"renders text and UI with"| shared
  routes -->|"mounts the debug overlay"| debug
  note1["Steps 7 and 8 do not call each other: the server pushes the edit to core over the Loro socket, and the editor shows it from its document session."]:::note
  note1 -.- core
```

## routes

The pages: TanStack file routes, and the server-side sign-in code.

Mount the account provider tree in the authenticated layout, never by pathname. Sign-out reaches `/end-session` by full document navigation.

- Kind: module
- Paths: `apps/app/src/routes`, `apps/app/src/server`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)

## project

The workspace shell: main and side panes, tabs, Works and routing.

- Kind: feature
- Paths: `apps/app/src/features/project`
- Docs: [CONTEXT](../../apps/app/src/features/project/.context/CONTEXT.md), [AGENTS](../../apps/app/src/features/project/AGENTS.md)
- Machines: [panes](../../apps/app/src/features/project/.context/pane-state-machine.md), [sidebar version](../../apps/app/src/features/project/.context/tree-version-state-machine.md), [project](../../apps/app/src/features/project/context/.context/state-machines.md)

## conversation

Chat and the Agent picker.

The transcript uses the same view model as `./mf`.

- Kind: group
- Opens: [Conversation](app-conversation.md)

## documents

Writing and reviewing documents.

- Kind: group
- Opens: [Documents](app-documents.md)

## library

The Spaces list, creation, publishing, public outputs, import, export and the account pages.

- Kind: group
- Opens: [Library](app-library.md)

## debug

The debug overlay: trace capture, model-request inspector, server feed.

- Kind: feature
- Paths: `apps/app/src/features/debug`
- Docs: [CONTEXT](../../apps/app/src/features/debug/.context/CONTEXT.md)
- Machines: [debug](../../apps/app/src/features/debug/.context/state-machines.md)

## client

Talking to the server: HTTP clients, query hooks, the thread store, providers.

- Kind: module
- Paths: `apps/app/src/client`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md), [chat-submissions CONTEXT](../../apps/app/src/client/chat-submissions/.context/CONTEXT.md), [recents CONTEXT](../../apps/app/src/client/recents/.context/CONTEXT.md)
- Machines: [chat submissions](../../apps/app/src/client/chat-submissions/.context/state-machines.md), [release](../../apps/app/src/client/release/.context/state-machines.md), [account](../../apps/app/src/client/account/.context/state-machines.md)

## core

The editor core: document sessions, the socket to the server, the tree list.

- Kind: group
- Opens: [Core](app-core.md)

## shared

Shared UI, helpers and rich text.

- Kind: group
- Opens: [Shared](app-shared.md)

## server

The server.

- Kind: context
- See: [server](system.md#server)
