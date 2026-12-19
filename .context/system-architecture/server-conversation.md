# Server: conversation

The domains behind a chat turn. Back to the [server](server.md).

```mermaid
flowchart LR
  runtime["runtime<br/><small>runs a turn with the model</small>"]:::domain
  threads["threads<br/><small>the saved thread and its event stream</small>"]:::domain
  notices["notices<br/><small>messages queued for the model</small>"]:::domain
  packages["packages<br/><small>which Agent and skills a chat uses</small>"]:::domain
  browser["browser<br/><small>the writer's tab</small>"]:::context
  web["Web and search services<br/><small>public pages and search results</small>"]:::external
  agents["outside agents<br/><small>connected apps and runners</small>"]:::external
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
  runtime -.->|"reads pending notices"| notices
  runtime -->|"reads the chat's Work"| workspace
  runtime -->|"charges model calls and searches"| account
  runtime -->|"searches and fetches pages"| web
  runtime -->|"stores addresses by chat root"| postgres
  runtime -->|"reads uploads and signs links"| files
  browser -->|"inspects and imports"| packages
  agents -->|"call Flow's tools over MCP"| runtime
  packages -.->|"AgentLevelFiles port"| documents
  packages -->|"stores baselines and revisions"| postgres
  packages -->|"stores public package trees"| files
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

Agent definitions and skills, loaded from Space and account packages. Without an Agent revision, a primary chat uses Flow’s base prompt, model defaults, and tools.

An invalid Agent or skill keeps its last saved version. Inspect does not write; Update and re-import advance the Live copy without publishing. Undo reads the original command outcome, not the package folder. Public package trees are kept forever in the object store, so a commit is downloaded from GitHub once. Curated packs, the starter grant and release notices read Flow's own marketplace copy, filled by the `curated-sync` lane, with no GitHub calls; release notices never install anything. Keep the GitHub API credential out of archive requests.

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

Agents Flow doesn't run itself, calling Flow's tools through `/mcp` with one of three
credentials. A **connected app** (Claude.ai, ChatGPT, Cursor, Claude Code as a client) holds an
OAuth grant until the writer disconnects it and names a chat by its handle; each call rechecks the
grant and that the writer can still read that chat. An **Events subscription** wakes a connected
app and is long-lived, so it rechecks the grant and the chat before every send and stops when
either is gone. A **runner turn token** (`fmcp1`) runs one turn of a Flow-owned chat and dies with
the turn.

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
