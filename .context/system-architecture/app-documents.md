# App: documents

The editing screens. A document opens from the workspace in main's tab row, or beside a chat (1); the editor binds a document session from the core (2); the core connects the Loro socket to the server (3) and the server's updates, the writer's and the model's, come back through it (4). A Work's draft is its tree changes and its fork rooms, one per document it changed: `draft-review` reads its Changes from the owner's draft list (5). Back to the [app](app.md).

```mermaid
flowchart LR
  editor["editor<br/><small>the editor and its toolbar</small>"]:::feature
  draft-review["draft-review<br/><small>Changes, Apply, Discard, Undo</small>"]:::feature
  links["links<br/><small>following an internal link</small>"]:::feature
  project["project<br/><small>the workspace shell</small>"]:::context
  core["core<br/><small>document sessions and the socket</small>"]:::context
  shared["shared<br/><small>UI and rich text</small>"]:::context
  conversation["conversation<br/><small>chat</small>"]:::context
  server["server<br/><small>the document socket</small>"]:::context
  project -->|"1. opens a document in main or beside a chat"| editor
  editor -->|"opens an Agent comment’s source chat through"| project
  editor -->|"2. binds the document session"| core
  core -->|"3. connects the Loro socket"| server
  server -->|"4. sends the document's updates"| core
  draft-review -->|"5. reads the Work's draft list"| server
  editor -->|"shows review controls from"| draft-review
  editor -->|"follows links with"| links
  conversation -->|"shows Drafted-documents cards from"| draft-review
  editor -->|"renders with"| shared
  note1["draft-review is where the model's edits become something the writer decides on: the Work's tree changes as Changes, then Apply, Discard or Undo."]:::note
  note1 -.- draft-review
```

## editor

Editor chrome and its surfaces over `core/editor`.

The pane owns the identity bar.

- Kind: feature
- Paths: `apps/app/src/features/editor`
- Docs: [CONTEXT](../../apps/app/src/features/editor/.context/CONTEXT.md), [AGENTS](../../apps/app/src/features/editor/AGENTS.md)
- Machines: [editor](../../apps/app/src/features/editor/.context/state-machines.md)

## draft-review

Review of a Work's draft: Changes, Apply, Discard, Undo.

- Kind: feature
- Paths: `apps/app/src/features/draft-review`
- Docs: [AGENTS](../../apps/app/src/features/draft-review/AGENTS.md), [runtime](../../apps/app/src/features/draft-review/.context/draft-review.md)
- Machines: [draft-review](../../apps/app/src/features/draft-review/.context/state-machines.md)
- Opens: [Drafts: Apply, Discard, Undo](draft-review.md)

## links

Following an internal link.

Internal links survive renames and moves.

- Kind: feature
- Paths: `apps/app/src/features/links`
- Docs: [CONTEXT](../../apps/app/src/features/links/.context/CONTEXT.md), [AGENTS](../../apps/app/src/features/links/AGENTS.md)

## project

The workspace shell.

- Kind: context
- See: [project](app.md#project)

## core

The editor core.

- Kind: context
- See: [core](app.md#core)

## shared

Shared UI and helpers.

- Kind: context
- See: [shared](app.md#shared)

## conversation

Chat and Agents.

- Kind: context
- See: [conversation](app.md#conversation)

## server

The server.

- Kind: context
- See: [server](system.md#server)
