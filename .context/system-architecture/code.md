# Code

The apps, and the packages under them. An arrow means "calls code from". The page shows layers,
not a path, so no arrow is numbered. No package imports an app, and `prosemirror-schema` and
`design-tokens` import no workspace code. `gateway` is not in this repository: it is
the `@meridian-flow/runtime/gateway` entry of [`@meridian-flow/runtime`](https://github.com/haowjy/meridian-runtime/tree/main/src/gateway) from npm. Where the code breaks its written rules is on
[dependencies](dependencies.md). `./mf` lives in `tools/`, outside these layers: see
[system](system.md#mf).

```mermaid
flowchart TB
  subgraph apps["Apps"]
    www["www<br/><small>the landing site</small>"]:::module
    app["app<br/><small>the writer's web app</small>"]:::module
    server["server<br/><small>HTTP and sockets, every domain's logic</small>"]:::module
  end
  thread-client["thread-client<br/><small>chat events into a view model</small>"]:::package
  agent-edit["agent-edit<br/><small>the model's document reads and writes</small>"]:::package
  project-tree["project-tree<br/><small>the project tree's records and replay</small>"]:::package
  command-driver["command-driver<br/><small>one delivery loop for commands</small>"]:::package
  loro-prosemirror["loro-prosemirror<br/><small>the editor bound to a Loro document</small>"]:::package
  document-model["document-model<br/><small>a document as Loro docs, and its rooms</small>"]:::package
  markup["markup<br/><small>text to document and back</small>"]:::package
  prosemirror-schema["prosemirror-schema<br/><small>the editor's node and mark schema</small>"]:::package
  database["database<br/><small>Postgres schema and migrations</small>"]:::package
  contracts["contracts<br/><small>the shapes that cross the wire</small>"]:::package
  design-tokens["design-tokens<br/><small>the one place for colours</small>"]:::package
  gateway["gateway<br/><small>one port to the model providers, from npm</small>"]:::external
  app -->|"follows a chat with"| thread-client
  server -->|"applies the model's edits with"| agent-edit
  app -->|"binds the editor to a room with"| loro-prosemirror
  server -->|"saves everything with"| database
  agent-edit -->|"reads and writes text with"| markup
  markup -->|"builds documents from"| prosemirror-schema
  database -->|"types its columns with"| contracts
  contracts -->|"takes usage and mock-script shapes from"| gateway
  server -->|"calls the models through"| gateway
  www -->|"takes colours from"| design-tokens
  app -->|"replays the project tree with"| project-tree
  server -->|"writes and replays the project tree with"| project-tree
  app -->|"delivers commands with"| command-driver
  loro-prosemirror -->|"reads and writes the document shape with"| document-model
  agent-edit -->|"plans and saves on Loro rooms with"| document-model
  server -->|"keeps documents' rooms with"| document-model
  document-model -->|"names rooms with"| contracts
  %% at www 0 0
  %% at app 365 0
  %% at server 760 0
  %% at design-tokens 0 215
  %% at command-driver 0 400
  %% at thread-client 0 595
  %% at loro-prosemirror 360 400
  %% at project-tree 350 215
  %% at agent-edit 730 215
  %% at database 1050 215
  %% at gateway 1050 590
  %% at markup 435 595
  %% at document-model 730 400
  %% at contracts 1030 403
  %% at prosemirror-schema 730 595
```

## app

`apps/app`: the writer's web app, its pages and its browser code.

- Kind: module
- Paths: `apps/app/src`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md), [app AGENTS](../../apps/app/AGENTS.md)
- Opens: [App](app.md)

## server

`apps/server`: the HTTP and WebSocket server and every domain's logic.

- Kind: module
- Paths: `apps/server/server`
- Docs: [server CONTEXT](../../apps/server/.context/CONTEXT.md), [server AGENTS](../../apps/server/AGENTS.md)
- Opens: [Server](server.md)

## www

`apps/www`: the public landing site.

- Kind: module
- Paths: `apps/www/src`
- Docs: [www AGENTS](../../apps/www/AGENTS.md)
- Machines: [landing](../../apps/www/src/features/landing/.context/state-machines.md)
- Opens: [www](www.md)

## contracts

The shapes that cross the wire.

- Kind: package
- Paths: `packages/contracts/src`
- Docs: [CONTEXT](../../packages/contracts/.context/CONTEXT.md), [AGENTS](../../packages/contracts/AGENTS.md)

## gateway

The model gateway: one streaming port to Anthropic, OpenAI, Gemini and OpenAI-compatible providers.

Flow wires the published `@meridian-flow/runtime/gateway`; its separate shapes entry has no Node built-ins or SDKs so it can reach the browser.

- Kind: external
- Paths: `apps/server/server/lib/gateway`
- Docs: [server gateway wiring CONTEXT](../../apps/server/server/lib/gateway/.context/CONTEXT.md), [package CONTEXT](https://github.com/haowjy/meridian-runtime/blob/main/src/gateway/.context/CONTEXT.md)

## database

The Drizzle schema and the migrations.

- Kind: package
- Paths: `packages/database/src`
- Docs: [CONTEXT](../../packages/database/.context/CONTEXT.md), [AGENTS](../../packages/database/AGENTS.md)

## design-tokens

The design tokens: the one place a raw colour may appear.

- Kind: package
- Paths: `packages/design-tokens/src`

## markup

The text and ProseMirror codecs, and the link rules the server and client share.

- Kind: package
- Paths: `packages/markup/src`
- Docs: [CONTEXT](../../packages/markup/.context/CONTEXT.md), [AGENTS](../../packages/markup/AGENTS.md)

## prosemirror-schema

The editor's node and mark schema, shared by the app and the server.

Update the app extensions in the same commit as a schema change.

- Kind: package
- Paths: `packages/prosemirror-schema/src`
- Docs: [CONTEXT](../../packages/prosemirror-schema/.context/CONTEXT.md), [AGENTS](../../packages/prosemirror-schema/AGENTS.md)

## agent-edit

The editing core for the model's document `read` and `edit`.

- Kind: package
- Paths: `packages/agent-edit/src`
- Docs: [CONTEXT](../../packages/agent-edit/.context/CONTEXT.md), [AGENTS](../../packages/agent-edit/AGENTS.md)

## project-tree

The project tree as an append-only list of records in a Loro document, and the replay that turns it into a tree.

- Kind: package
- Paths: `packages/project-tree/src`
- Docs: [CONTEXT](../../packages/project-tree/.context/CONTEXT.md), [AGENTS](../../packages/project-tree/AGENTS.md)

## command-driver

Shared delivery for commands that may have landed.

- Kind: package
- Paths: `packages/command-driver/src`
- Docs: [AGENTS](../../packages/command-driver/AGENTS.md)
- Machines: [command-driver](../../packages/command-driver/.context/state-machines.md)

## thread-client

The thread socket client and view model, shared by the app and `./mf`.

- Kind: package
- Paths: `packages/thread-client/src`
- Docs: [CONTEXT](../../packages/thread-client/.context/CONTEXT.md), [AGENTS](../../packages/thread-client/AGENTS.md)
- Machines: [thread-client](../../packages/thread-client/.context/state-machines.md)

## loro-prosemirror

ProseMirror binding for the Loro document shape.

Peer batches must enter through `importRemoteUpdate` so they respect composition.

- Kind: package
- Paths: `packages/loro-prosemirror/src`
- Docs: [AGENTS](../../packages/loro-prosemirror/AGENTS.md)

## document-model

Shared Loro document shape.

No ProseMirror at runtime: the binding supplies schema facts.

- Kind: package
- Paths: `packages/document-model/src`
- Machines: [Document model](../../packages/document-model/.context/state-machines.md)
- Docs: [AGENTS](../../packages/document-model/AGENTS.md)
