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

The `_authenticated` layout mounts one provider tree for every route, `AccountComposition` from `client/account`: do not gate a provider by pathname. `/end-session`, which `/logout` loads after counting the sign-out in the browser, is reached only as a full document, never by a client-side navigation. The code in `src/server` runs `meridianAuthkitMiddleware` and keeps the list of which `/api` routes the app owns and which go to the server.

- Kind: module
- Paths: `apps/app/src/routes`, `apps/app/src/server`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)

## project

The workspace shell: main and side panes, tabs, Works and routing.

Two panes always hold different kinds: main shows a document or a chat (the Write | Chat switch picks which), and the side shows the other kind. Main keeps one row of tabs per kind. The sidebar strip holds Chats, Space files (with an inline collapsible Changes section while there are drafts to review), Attached spaces, Your files and Agents. The Live/Draft chip switches the Space tree between Live and the Work's draft. Scratch (under a named Work), Unfiled and Trash sit in the footer.

`shell` draws the sidebar and main's band, `side` the other pane, `routing` turns a Space address into what main shows, `context` hosts documents and the file tree, `work` manages Works, and `mobile` is the phone layout. The pane page says where an item opens.

The largest feature: every other feature except `billing` imports it or is imported by it.

- Kind: feature
- Paths: `apps/app/src/features/project`
- Docs: [CONTEXT](../../apps/app/src/features/project/.context/CONTEXT.md), [AGENTS](../../apps/app/src/features/project/AGENTS.md)
- Machines: [panes](../../apps/app/src/features/project/.context/pane-state-machine.md), [sidebar version](../../apps/app/src/features/project/.context/tree-version-state-machine.md), [project](../../apps/app/src/features/project/context/.context/state-machines.md)
- Drift: Features import each other freely: `project` imports `draft-review` from 19 files, `project` imports `chat` from 14, `chat` imports `project` from 22, `editor` imports `draft-review` from 4 (tests left out). No rule forbids it.

## conversation

Chat and the Agent picker.

`chat` draws the transcript from the same view model `./mf` prints; its composer is `chat/composer`. `agents` is the picker and the Agent identity a new chat records.

- Kind: group
- Opens: [Conversation](app-conversation.md)

## documents

Writing and reviewing documents.

`editor` is the editor's chrome and surfaces, `draft-review` is Changes, Apply, Discard and Undo, `links` follows an internal link.

- Kind: group
- Opens: [Documents](app-documents.md)

## library

The Spaces list, creation, publishing, public outputs, import, export and the account pages.

`home`, `creation`, `outputs`, `public-outputs`, `import`, `export`, `account`, `billing` and `connections`: the screens around the workspace and the public reader/player routes.

- Kind: group
- Opens: [Library](app-library.md)

## debug

The debug overlay: trace capture, model-request inspector, server feed.

A pill shows transport health; inspectors open by alt-clicking the transcript or the composer. Read-only.

- Kind: feature
- Paths: `apps/app/src/features/debug`
- Docs: [CONTEXT](../../apps/app/src/features/debug/.context/CONTEXT.md)
- Machines: [debug](../../apps/app/src/features/debug/.context/state-machines.md)

## client

Talking to the server: HTTP clients, query hooks, the thread store, providers.

HTTP clients, React Query hooks, the thread store and the transport provider. `account` is what one signed-in account holds: its lifetime (document sessions, tree lists, removal, draft commands, sign-out) and the one provider tree `/_authenticated` mounts. Also chat submissions and the project creation record, which let the app show a result before the server answers, recents, `release` (what the tab knows about the app being deployed under it) and `draft-commands`, the account's draft and press command owner. `project-shell` holds main's open tabs, the last item of each kind on screen (the pane slots) and each document's view, per browser tab, and the account's presented documents, the removal coordinator that closes a removed document's tabs, and the route request types they name.

- Kind: module
- Paths: `apps/app/src/client`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md), [chat-submissions CONTEXT](../../apps/app/src/client/chat-submissions/.context/CONTEXT.md), [recents CONTEXT](../../apps/app/src/client/recents/.context/CONTEXT.md)
- Machines: [chat submissions](../../apps/app/src/client/chat-submissions/.context/state-machines.md), [release](../../apps/app/src/client/release/.context/state-machines.md), [account](../../apps/app/src/client/account/.context/state-machines.md)
- Drift: No written dependency rule covers the app's layers. `client` imports `features` in one place (chat submissions' `whenDerived` from `features/chat`), and `core` imports `client` and `components`.

## core

The editor core: document sessions, the socket to the server, the tree list.

`core-editor`, `core-transport`, `core-local-copy`, `core-tree-list`, `core-project-tree`, `core-uploads` and `core-completion`. They draw nothing of their own; the features use them.

- Kind: group
- Opens: [Core](app-core.md)

## shared

Shared UI, helpers and rich text.

`components` (UI primitives and the composer), `hooks`, `lib` (utils, i18n, the optimistic send helper) and `rich-content` (Markdown through the markup codec).

- Kind: group
- Opens: [Shared](app-shared.md)

## server

The server.

HTTP, the thread socket and the Loro socket.

- Kind: context
- See: [server](system.md#server)
