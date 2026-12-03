# App: library

The screens around the workspace and the public output routes. The route mounts the Spaces list (1); the writer opens the new-Space dialog (2) and the dialog starts the create command through the client (3), showing the Space before the server answers. Import, export and Outputs authoring open from the workspace; public output links (`/o/$slugOrToken`, `/r/$token`) mount `public-outputs` directly. Back to the [app](app.md).

```mermaid
flowchart LR
  home["home<br/><small>Spaces list and invites</small>"]:::feature
  creation["creation<br/><small>the new-Space dialog</small>"]:::feature
  outputs["outputs<br/><small>publishing, releases, links, comments</small>"]:::feature
  public-outputs["public-outputs<br/><small>reader, web game, roleplay, video</small>"]:::feature
  import["import<br/><small>pick files, upload, follow the import</small>"]:::feature
  export["export<br/><small>the project ZIP dialog</small>"]:::feature
  account["account<br/><small>the account menu and settings</small>"]:::feature
  connections["connections<br/><small>the writer's MCP connections</small>"]:::feature
  billing["billing<br/><small>usage and credits</small>"]:::feature
  routes["routes<br/><small>the pages</small>"]:::context
  project["project<br/><small>the workspace shell</small>"]:::context
  client["client<br/><small>HTTP clients</small>"]:::context
  server["server<br/><small>HTTP</small>"]:::context
  routes -->|"1. mounts the Spaces list"| home
  home -->|"2. opens the new-Space dialog"| creation
  creation -->|"3. creates the Space through"| client
  client -->|"asks the server to create it"| server
  routes -->|"mounts Space publishing"| outputs
  routes -->|"mounts public and token links"| public-outputs
  project -->|"opens the import menu"| import
  project -->|"opens the export dialog"| export
  home -->|"shows the account menu from"| account
  account -->|"shows the Connections section from"| connections
  connections -->|"adds, checks and removes connections through"| client
  project -->|"marks a connection that isn't working in a new chat with"| connections
  routes -->|"mounts the usage page"| billing
  %% at routes 0 200
  %% at home 330 200
  %% at creation 645 200
  %% at client 995 200
  %% at server 995 0
  %% at outputs 0 0
  %% at public-outputs 0 400
  %% at billing 0 600
  %% at account 330 0
  %% at connections 645 0
  %% at project 330 400
  %% at import 650 400
  %% at export 645 600
```

## home

The Spaces library, invite acceptance, and the new-Space entry.

The root screen after sign-in: lists the writer's Spaces (`Yours` and `Shared with me` once shared Spaces exist, with role chips on shared cards) and handles `/invites/$token`.

- Kind: feature
- Paths: `apps/app/src/features/home`

## creation

The dialog for creating a Space.

The command that lets the app open a new project before the server answers is the driver's `project_create` kind (`client/query/project-commands.ts`). Renaming it is `project_rename` in the same file. A chat's model and reasoning overrides are the `thread_set_overrides` kind (`client/query/thread-overrides-command.ts`), and renaming, pinning, deleting and restoring a chat are `chat_rename`, `chat_favorite`, `chat_delete` and `chat_restore` (`client/query/chat-commands.ts`). Undo of a chat delete opens its route once the restore is journaled, then mounts the chat and its update stream after restore settles.

- Kind: feature
- Paths: `apps/app/src/features/creation`

## outputs

Authoring and managing published Outputs for a Space (`/spaces/$projectId/outputs`).

Creates output targets (Editorial, Web Game, Roleplay, Video), selects source folders/files (including mounted Spaces), publishes immutable releases, manages revocable links, and triages reader comments across releases.

- Kind: feature
- Paths: `apps/app/src/features/outputs`

## public-outputs

Public, unlisted, and invite-only consumption routes (`/o/$slugOrToken`, `/r/$token`).

Renders Editorial readers (sanitized Markdown, nav tree, RSS, current-release comments), runs Web Games inside `<iframe sandbox="allow-scripts">` with a `postMessage` save bridge, runs actor-pays Roleplay sessions, and downloads Video bundles. Sets `referrerPolicy="no-referrer"` on bearer-token pages.

- Kind: feature
- Paths: `apps/app/src/features/public-outputs`

## import

Pick or drop files, upload them, and follow the import.

An account-lifetime coordinator keeps an import running while the writer navigates.

- Kind: feature
- Paths: `apps/app/src/features/import`
- Docs: [CONTEXT](../../apps/app/src/features/import/.context/CONTEXT.md), [AGENTS](../../apps/app/src/features/import/AGENTS.md)
- Machines: [import](../../apps/app/src/features/import/.context/state-machines.md)

## export

The project ZIP dialog.

Asks the server for a ZIP of the live documents. Drafts are not in it.

- Kind: feature
- Paths: `apps/app/src/features/export`

## account

The account menu and the settings dialog.

The menu and the settings dialog (with a phone variant). The provider that caches account settings is in `client/account`.

- Kind: feature
- Paths: `apps/app/src/features/account`

## connections

The writer's connections to MCP servers, in settings and in a new chat.

The Connections section of the settings dialog: inside a project, "All my projects" and "This
project"; adding, choosing tools, status with Try again and Update the token, the shadow note,
and remove with Undo. A new chat's composer shows a card for a connection that isn't working. The
list is one query (`client/query/useMcpConnections.ts`): reading it starts the server's checks, so
it is read at app open, on return, and once a minute while a screen shows an unreachable
connection. The server's `mcp-connections-hint`
makes it stale.

- Kind: feature
- Paths: `apps/app/src/features/connections`

## billing

The usage and credits page.

Shows what the server's credit ledger reports. The browser never computes a balance.

- Kind: feature
- Paths: `apps/app/src/features/billing`
- Docs: [AGENTS](../../apps/app/src/features/billing/AGENTS.md)

## routes

The app's routes.

Each URL mounts a screen.

- Kind: context
- See: [routes](app.md#routes)

## project

The workspace shell.

Main and side panes, sidebar, tabs, Works and routing.

- Kind: context
- See: [project](app.md#project)

## client

Talking to the server.

HTTP clients, query hooks and the thread store.

- Kind: context
- See: [client](app.md#client)

## server

The server.

HTTP, the thread socket and the Loro socket.

- Kind: context
- See: [server](system.md#server)
