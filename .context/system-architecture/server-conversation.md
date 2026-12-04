# Server: conversation

The domains behind a chat turn, in the order a message uses them. The browser sends the message to `runtime` (1); `runtime` saves the writer's turn through `threads` (2), loads Agent and skills from `packages` (3), asks the model (4), runs the model's tool calls on documents (5), saves each turn and block through `threads` (6), and `threads` streams the events back to the browser (7). Unnumbered arrows are side paths. Back to the [server](server.md); the same path as calls: [a message becomes an edit](flows/message-becomes-edit.md).

```mermaid
flowchart LR
  runtime["runtime<br/><small>runs a turn with the model</small>"]:::domain
  threads["threads<br/><small>the saved thread and its event stream</small>"]:::domain
  notices["notices<br/><small>messages queued for the model</small>"]:::domain
  packages["packages<br/><small>which Agent and skills a chat uses</small>"]:::domain
  browser["browser<br/><small>the writer's tab</small>"]:::context
  web["Web and search services<br/><small>public pages and search results</small>"]:::external
  agents["outside agents<br/><small>claude or codex, hosted or local</small>"]:::external
  models["models<br/><small>the AI providers</small>"]:::context
  postgres["postgres<br/><small>the one database</small>"]:::context
  documents["documents<br/><small>the writer's documents</small>"]:::context
  workspace["workspace<br/><small>projects and Works</small>"]:::context
  account["account<br/><small>credits</small>"]:::context
  files["files<br/><small>bytes, previews and extracted text</small>"]:::context
  browser -->|"1. sends the message"| runtime
  runtime -->|"2. saves the writer's turn"| threads
  runtime -->|"3. loads Agent and skills"| packages
  runtime -->|"4. asks for a reply"| models
  runtime -->|"5. runs the model's tool calls on documents"| documents
  runtime -->|"6. saves each turn and block"| threads
  threads -->|"7. streams the events"| browser
  threads -->|"journals the events"| postgres
  runtime -->|"reads pending notices"| notices
  threads -->|"queues a Work change"| notices
  runtime -->|"reads the chat's Work"| workspace
  runtime -->|"charges model calls and searches"| account
  runtime -->|"searches and fetches pages"| web
  runtime -->|"stores addresses by chat root"| postgres
  runtime -->|"reads uploads and signs links"| files
  browser -->|"inspects and imports"| packages
  agents -->|"call Flow's tools over MCP, one turn per token"| runtime
  packages -.->|"AgentLevelFiles port"| documents
  packages -->|"stores baselines and revisions"| postgres
  %% at browser 0 180
  %% at runtime 300 180
  %% at threads 665 180
  %% at postgres 1000 180
  %% at packages 300 410
  %% at models 300 0
  %% at documents 660 410
  %% at notices 665 0
  %% at web 0 0
  %% at agents -300 180
  %% at files 0 410
  %% at workspace 1000 410
  %% at account 1000 0
```

## runtime

Runs a turn: streams the thread through a model with tools and persists the result.

A new Agent or compaction starts a prompt epoch. Otherwise keep baked declarations and dispatch against the current tool surface announced by hidden `tool_updates`.

- Kind: domain
- Paths: `apps/server/server/domains/runtime`
- Docs: [CONTEXT](../../apps/server/server/domains/runtime/.context/CONTEXT.md)
- Machines: [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md)
- Breaks: Its ties to other domains are the rows under "The runtime's ties" on [dependencies](dependencies.md#the-runtimes-ties-to-document-billing-and-work-code).

## threads

Durable threads, turns, blocks and the event journal.

Postgres notifications wake the hub; the journal, not the notification, carries the event.

- Kind: domain
- Paths: `apps/server/server/domains/threads`
- Docs: [CONTEXT](../../apps/server/server/domains/threads/.context/CONTEXT.md)
- Machines: [threads](../../apps/server/server/domains/threads/.context/state-machines.md)

## notices

A durable queue of notices delivered into the model's context.

Keep delivered notice bytes stable to preserve the cached prefix.

- Kind: domain
- Paths: `apps/server/server/domains/notices`
- Docs: [CONTEXT](../../apps/server/server/domains/notices/.context/CONTEXT.md)

## packages

Agent definitions and skills, loaded from packages.

An invalid Agent or skill keeps its last saved version. Inspect does not write; Update and Undo update leave files unsaved. A starter grant uses pinned archives in the image, not GitHub. Keep the GitHub API credential out of archive requests.

- Kind: domain
- Paths: `apps/server/server/domains/packages`
- Docs: [CONTEXT](../../apps/server/server/domains/packages/.context/CONTEXT.md)

## browser

The writer's browser tab.

- Kind: context
- See: [browser](system.md#browser)

## models

The model providers.

- Kind: context
- See: [models](system.md#models)

## web

The web tools call fetch and search through the shared runtime package.

- Kind: external
- Docs: [web wiring](../../apps/server/server/lib/web/.context/CONTEXT.md)

## agents

Agents Flow doesn't run itself, calling Flow's tools through the project's MCP endpoint
with a bearer token for one chat turn.

- Kind: external
- Paths: `apps/server/server/lib/mcp-server`
- Docs: [Flow MCP server](../../apps/server/server/lib/mcp-server/.context/CONTEXT.md)

## postgres

The one database.

- Kind: context
- See: [postgres](system.md#postgres)

## documents

The writer's documents.

- Kind: context
- See: [documents](server.md#documents)

## workspace

Projects and Works.

- Kind: context
- See: [workspace](server.md#workspace)

## account

Credits, settings and safe logging.

- Kind: context
- See: [account](server.md#account)

## files

Import, export, uploads and bytes.

- Kind: context
- See: [files](server.md#files)
