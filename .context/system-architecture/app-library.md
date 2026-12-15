# App: library

The screens around the workspace, and the public output routes. Back to the [app](app.md).

```mermaid
flowchart LR
  home["home<br/><small>Spaces list and invites</small>"]:::feature
  creation["creation<br/><small>the new-Space dialog</small>"]:::feature
  outputs["outputs<br/><small>publishing, releases, links, comments</small>"]:::feature
  public-outputs["public-outputs<br/><small>reader, web game, roleplay, video</small>"]:::feature
  import["import<br/><small>pick files, upload, follow the import</small>"]:::feature
  export["export<br/><small>the project ZIP dialog</small>"]:::feature
  account["account<br/><small>the account menu and settings</small>"]:::feature
  providers["providers<br/><small>AI accounts and API keys</small>"]:::feature
  connections["connections<br/><small>the writer's MCP connections</small>"]:::feature
  connected-apps["connected-apps<br/><small>local apps connected to Flow</small>"]:::feature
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
  account -->|"shows the AI accounts section from"| providers
  providers -->|"saves, checks, routes and removes keys through"| client
  account -->|"shows the Connections section from"| connections
  connections -->|"adds, checks and removes connections through"| client
  account -->|"shows the Connected apps section from"| connected-apps
  connected-apps -->|"lists and disconnects apps through"| client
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
  %% at providers 645 100
  %% at connections 645 0
  %% at project 330 400
  %% at import 650 400
  %% at export 645 600
```

## home

The Spaces library, invite acceptance, and the new-Space entry.

- Kind: feature
- Paths: `apps/app/src/features/home`

## creation

The dialog for creating a Space.

- Kind: feature
- Paths: `apps/app/src/features/creation`

## outputs

Authoring and managing published Outputs for a Space (`/spaces/$projectId/outputs`).

- Kind: feature
- Paths: `apps/app/src/features/outputs`

## public-outputs

Public, unlisted, and invite-only consumption routes (`/o/$slugOrToken`, `/r/$token`).

Web Games use a sandbox without same-origin authority. Bearer-token pages must not send referrers.

- Kind: feature
- Paths: `apps/app/src/features/public-outputs`

## import

Pick or drop files, upload them, and follow the import.

The coordinator outlives navigation.

- Kind: feature
- Paths: `apps/app/src/features/import`
- Docs: [CONTEXT](../../apps/app/src/features/import/.context/CONTEXT.md), [AGENTS](../../apps/app/src/features/import/AGENTS.md)
- Machines: [import](../../apps/app/src/features/import/.context/state-machines.md)

## export

The project ZIP dialog.

- Kind: feature
- Paths: `apps/app/src/features/export`

## account

The account menu and the settings dialog.

- Kind: feature
- Paths: `apps/app/src/features/account`

## providers

The writer's AI provider accounts and routing (Anthropic API key vs Flow credits), in settings.

- Kind: feature
- Paths: `apps/app/src/features/providers`

## connections

The writer's connections to MCP servers, in settings and in a new chat.

Reading the list starts server checks; keep the single shared query.

- Kind: feature
- Paths: `apps/app/src/features/connections`

## connected-apps

Local apps connected to the writer's Flow account over `/mcp`, plus copy-paste setup snippets.

- Kind: feature
- Paths: `apps/app/src/features/connected-apps`

## billing

The usage and credits page.

The browser never computes the balance.

- Kind: feature
- Paths: `apps/app/src/features/billing`
- Docs: [AGENTS](../../apps/app/src/features/billing/AGENTS.md)

## routes

The app's routes.

- Kind: context
- See: [routes](app.md#routes)

## project

The workspace shell.

Chat-restore Undo opens the route after journaling; the chat and its stream wait for settlement.

- Kind: context
- See: [project](app.md#project)

## client

Talking to the server.

- Kind: context
- See: [client](app.md#client)

## server

The server.

- Kind: context
- See: [server](system.md#server)
