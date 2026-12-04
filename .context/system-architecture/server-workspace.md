# Server: workspace

The domains about the writer's Space and what they were doing in it. Opening a Space: `projects` checks the writer's Space membership and role (1), and `recent-documents` lists what was opened lately from the document catalog (2). Archiving or deleting a Work reaches into the documents group and the object store. Back to the [server](server.md).

```mermaid
flowchart LR
  projects["projects<br/><small>Spaces, membership, invites and Works</small>"]:::domain
  recent-documents["recent-documents<br/><small>what the writer opened lately</small>"]:::domain
  browser["browser<br/><small>the writer's tab</small>"]:::context
  conversation["conversation<br/><small>the chat's Work</small>"]:::context
  documents["documents<br/><small>the writer's documents</small>"]:::context
  postgres["postgres<br/><small>the one database</small>"]:::context
  objectstore["objectstore<br/><small>file bytes</small>"]:::context
  browser -->|"1. opens a Space or manages members"| projects
  browser -->|"2. asks for recent documents"| recent-documents
  projects -->|"archives and deletes a Work's documents"| documents
  conversation -->|"gates each write on the chat's Work"| projects
  projects -->|"keeps Spaces, members, invites and Works"| postgres
  projects -->|"purges a deleted Work's bytes"| objectstore
  note1["Archiving or deleting a Work reaches into the documents group and the object store, which is why projects has arrows out of this group."]:::note
  note1 -.- projects
```

## projects

Spaces, membership, invites, bootstrap and the Work lifecycle.

Revocation drops open rooms and subscriptions. Work writes read lifecycle under the same project key as archive and delete.

- Kind: domain
- Paths: `apps/server/server/domains/projects`
- Docs: [CONTEXT](../../apps/server/server/domains/projects/.context/CONTEXT.md)
- Machines: [projects](../../apps/server/server/domains/projects/.context/state-machines.md)

## recent-documents

Recently opened documents.

Use the catalog through the public indexes, not the Context port.

- Kind: domain
- Paths: `apps/server/server/domains/recent-documents`

## browser

The writer's browser tab.

- Kind: context
- See: [browser](system.md#browser)

## conversation

Chat turns and the model.

- Kind: context
- See: [conversation](server.md#conversation)

## documents

The writer's documents.

- Kind: context
- See: [documents](server.md#documents)

## postgres

The one database.

- Kind: context
- See: [postgres](system.md#postgres)

## objectstore

Where file bytes live.

- Kind: context
- See: [objectstore](system.md#objectstore)
