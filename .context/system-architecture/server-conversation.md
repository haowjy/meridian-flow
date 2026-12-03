# Server: conversation

The domains behind a chat turn, in the order a message uses them. The browser sends the message to `runtime` (1); `runtime` saves the writer's turn through `threads` (2), loads the Agent and its skills from `packages` (3), asks the model (4), runs the model's tool calls on documents (5), saves each turn and block through `threads` (6), and `threads` streams the events back to the browser (7). Unnumbered arrows are side paths. Back to the [server](server.md); the same path as calls: [a message becomes an edit](flows/message-becomes-edit.md).

```mermaid
flowchart LR
  runtime["runtime<br/><small>runs a turn with the model</small>"]:::domain
  threads["threads<br/><small>the saved thread and its event stream</small>"]:::domain
  notices["notices<br/><small>messages queued for the model</small>"]:::domain
  packages["packages<br/><small>which Agent and skills a chat uses</small>"]:::domain
  browser["browser<br/><small>the writer's tab</small>"]:::context
  web["public web and search services"]:::context
  auth["authenticated request<br/><small>provisions the account</small>"]:::context
  bundle["writing pack<br/><small>pinned archives in the server image</small>"]:::context
  github["GitHub<br/><small>Agent and skill packages</small>"]:::context
  models["models<br/><small>the AI providers</small>"]:::context
  postgres["postgres<br/><small>the one database</small>"]:::context
  documents["documents<br/><small>the writer's documents</small>"]:::context
  workspace["workspace<br/><small>projects and Works</small>"]:::context
  account["account<br/><small>credits</small>"]:::context
  files["files<br/><small>bytes, previews and extracted text</small>"]:::context
  browser -->|"1. sends the message"| runtime
  runtime -->|"2. saves the writer's turn"| threads
  runtime -->|"3. loads the Agent and its skills"| packages
  runtime -->|"4. asks for a reply"| models
  runtime -->|"5. runs the model's tool calls on documents"| documents
  runtime -->|"6. saves each turn and block"| threads
  threads -->|"7. streams the events"| browser
  threads -->|"journals the events"| postgres
  runtime -->|"reads pending notices"| notices
  threads -->|"queues a notice when a chat changes Work"| notices
  runtime -->|"reads the chat's Work"| workspace
  runtime -->|"charges credits for model calls and found searches"| account
  runtime -->|"searches and fetches given addresses through lib/web"| web
  runtime -->|"records given addresses by chat root"| postgres
  runtime -->|"signs links to the pictures and PDFs the model reads, and loads extracted text"| files
  browser -->|"inspects and imports a package"| packages
  auth -->|"starts the one-time grant without waiting"| packages
  packages -->|"reads pinned trees for the grant"| bundle
  packages -->|"reads tags, resolves refs and fetches pinned trees for user imports"| github
  packages -.->|"AgentLevelFiles: reads and writes live package files"| documents
  packages -->|"reuses and keeps baselines, saves revisions"| postgres
  note1["A notice is a message for the model, not the writer. runtime reads the queued ones at each model call and adds them to the thread as one trailing system turn."]:::note
  note1 -.- notices
```

## runtime

Runs a turn: streams the thread through a model with tools and persists the result.

A run takes a writer message, calls the model with tools, saves the turns and emits `OrchestratorEvent`s. The model gateway has one registry and one retry loop.

- Kind: domain
- Paths: `apps/server/server/domains/runtime`
- Docs: [CONTEXT](../../apps/server/server/domains/runtime/.context/CONTEXT.md)
- Machines: [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md)
- Breaks: Its ties to other domains are the rows under "The runtime's ties" on [dependencies](dependencies.md#the-runtimes-ties-to-document-billing-and-work-code).

## threads

Durable threads, turns, blocks and the event journal.

Owns the event hub, the projector to AG-UI events, each thread's Work, and chat visibility (`private` by default, or `space` for read-only sharing with Space members who can fork to continue). Postgres notifications only wake the hub; they never carry the event. Cold replay reads the whole history.

- Kind: domain
- Paths: `apps/server/server/domains/threads`
- Docs: [CONTEXT](../../apps/server/server/domains/threads/.context/CONTEXT.md)
- Machines: [threads](../../apps/server/server/domains/threads/.context/state-machines.md)

## notices

A durable queue of notices delivered into the model's context.

Runtime delivers pending notices at call boundaries, and the bytes stay identical on later requests so the cached prefix holds.

- Kind: domain
- Paths: `apps/server/server/domains/notices`
- Docs: [CONTEXT](../../apps/server/server/domains/notices/.context/CONTEXT.md)

## packages

Agent definitions and skills, loaded from packages.

Resolves which Agent and skills a thread uses, from the saved version of each package (the writer's Save, or the AI's `save_agents`, checks a package's files and publishes them; a package is used only once saved), compiled into revisions that never change. A chat pins named skills and subagents from the project catalog in its binding, including names from other saved packages. Bad references and unknown tool rules warn and drop out without stopping the Agent. An Agent or skill whose file has an error keeps its last saved version in use; a new chat binds the newest saved Agent of the picked name.

GitHub import separates review from writing. `POST /api/agents/imports/inspect` reads the selected commit
and previews the package and its dependencies for the requested destination without writing. `POST /api/agents/imports`
takes that pin, resolves against the level's kept baselines, writes the package and the
selected dependency files through `AgentLevelFiles`, and saves them together.
`POST /api/agents/imports/update` and `POST /api/agents/imports/update/undo` use the same live write path
but leave the files Unsaved. `GET /api/agents/upstream-file` reads the kept upstream version for comparison.
The first authenticated requests for an account can start a background grant. One request claims it
under the account write key; the grant imports and saves from the bundled archives without GitHub.

- Kind: domain
- Paths: `apps/server/server/domains/packages`
- Docs: [CONTEXT](../../apps/server/server/domains/packages/.context/CONTEXT.md)

## github

The GitHub adapter lists tags and fetches commit archives for Inspect, Import and Update.
The archive receives no credential; the configured credential goes only to GitHub's API.

- Kind: context

## browser

The writer's browser tab.

Holds the HTTP client, the thread socket and the Loro socket.

- Kind: context
- See: [browser](system.md#browser)

## models

The model providers.

Called through the model gateway `lib/gateway/` builds and hands the runtime (`LlmGateway`).

- Kind: context
- See: [models](system.md#models)

## public web and search services

Used by the web tools through the shared runtime package. See [web wiring](../../apps/server/server/lib/web/.context/CONTEXT.md).

## postgres

The one database.

Every domain's tables.

- Kind: context
- See: [postgres](system.md#postgres)

## documents

The writer's documents.

The group of `collab`, `context`, `tree` and `file-policy`.

- Kind: context
- See: [documents](server.md#documents)

## workspace

Projects and Works.

The group of `projects` and `recent-documents`.

- Kind: context
- See: [workspace](server.md#workspace)

## account

Credits, settings and safe logging.

The group of `billing`, `preferences`, `mcp` and `observability`.

- Kind: context
- See: [account](server.md#account)

## files

Import, export, uploads and bytes.

The group of `import`, `export`, `outputs`, `file-intake` and `storage`.

- Kind: context
- See: [files](server.md#files)
