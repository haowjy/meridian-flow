# Server: files

The domains that move bytes. Back to the [server](server.md).

```mermaid
flowchart LR
  import["import<br/><small>uploads a folder and builds its tree</small>"]:::domain
  outputs["outputs<br/><small>publishes immutable releases</small>"]:::domain
  export["export<br/><small>streams a project as a ZIP</small>"]:::domain
  file-intake["file-intake<br/><small>classifies files, makes previews, extracts text</small>"]:::domain
  storage["storage<br/><small>puts and gets bytes</small>"]:::domain
  browser["browser<br/><small>the writer's tab</small>"]:::context
  documents["documents<br/><small>the writer's documents</small>"]:::context
  conversation["conversation<br/><small>the model's pictures, PDFs and text</small>"]:::context
  objectstore["objectstore<br/><small>file bytes</small>"]:::context
  browser -->|"1. uploads the chosen files"| import
  import -->|"2. stages the bytes"| storage
  import -->|"3. classifies and makes previews"| file-intake
  import -->|"4. writes the whole tree at once"| documents
  storage -->|"puts and gets"| objectstore
  export -->|"reads the document inventory"| documents
  export -->|"reads file bytes"| storage
  export -->|"streams the ZIP"| browser
  play["play sessions<br/><small>player state and release ID</small>"]:::context
  gateway["gateway<br/><small>model calls and actor billing</small>"]:::context
  browser -->|"publishes, reads, plays or downloads a release"| outputs
  outputs -->|"reads and saves player state, never Live"| play
  outputs -->|"runs billed roleplay calls"| gateway
  outputs -->|"captures selected live documents"| documents
  outputs -->|"copies and streams release bytes"| storage
  conversation -->|"loads previews and extracted text"| file-intake
  conversation -->|"signs links to the original bytes"| storage
  note1["The browser never drives organizing; the server finishes an import without it."]:::note
  note1 -.- import
```

## import

Upload-first import of a folder or files into a project.

Import IDs are permanent tombstones so late replays and cross-account collisions can't recreate a past import; reveal commits the whole tree at once.

- Kind: domain
- Paths: `apps/server/server/domains/import`
- Docs: [CONTEXT](../../apps/server/server/domains/import/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/import/AGENTS.md)
- Machines: [import](../../apps/server/server/domains/import/.context/state-machines.md)

## export

Streams a project as a ZIP of live documents.

Drafts are excluded; capture inventory before reading content. No ZIP64 (`fflate` lacks it).

- Kind: domain
- Paths: `apps/server/server/domains/export`
- Docs: [CONTEXT](../../apps/server/server/domains/export/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/export/AGENTS.md)

## outputs

Publishes immutable Space Snapshots (releases) for reading, review, play or ZIP export; see [Releases](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/outputs/releases.md) and [Play and Export](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/outputs/play.md).

- Kind: domain
- Paths: `apps/server/server/domains/outputs`
- Machines: [Outputs](../../apps/server/server/domains/outputs/.context/state-machines.md)
- Docs: [CONTEXT](../../apps/server/server/domains/outputs/.context/CONTEXT.md)

## play

One account or guest's play state, bound to the release it started on.

Republishing must not move an existing player session to the new release.

- Kind: context
- See: [outputs](#outputs)

## gateway

The shared model and billing path for roleplay turns.

The player pays for model calls, not the publisher, so a published game can't drain its writer's credit ([Play and Export](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/outputs/play.md#roleplay-is-not-a-chat)).

- Kind: context
- See: [models](system.md#models)

## file-intake

Classifies uploaded files, makes image previews and extracts text from PDFs and EPUBs.

Build `sharp` on the target platform because it ships per-OS/arch native `.node` and libvips binaries.

- Kind: domain
- Paths: `apps/server/server/domains/file-intake`

## storage

`ObjectStorePort`: put, get, stream, copy, sign and list bytes. A signed link is what a model provider fetches.

The store does not interpret what the bytes mean.

- Kind: domain
- Paths: `apps/server/server/domains/storage`
- Docs: [CONTEXT](../../apps/server/server/domains/storage/.context/CONTEXT.md)

## browser

The writer's browser tab.

- Kind: context
- See: [browser](system.md#browser)

## documents

The writer's documents.

- Kind: context
- See: [documents](server.md#documents)

## conversation

Chat turns and the model.

- Kind: context
- See: [conversation](server.md#conversation)

## objectstore

Where file bytes live.

- Kind: context
- See: [objectstore](system.md#objectstore)
