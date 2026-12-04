# @meridian/agent-edit

Terms: [Flow glossary](../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [edit boundary](src/integration.ts)
- [target resolution](src/resolver/resolve.ts)
- [applying resolved edits](src/apply/apply-edits.ts)
- [model observations](src/frontier.ts)

Editing core for the model's document tools, write handles and the receipts their
Undo reads: `createEditCore` (design §5) on the host's `DocumentRooms`. A write commits at its
tool call; even a batch of edits is one command. Hosts supply the rooms, write ordinals, document
edits, the codec and the link ports; the core builds its model from the schema it is given. This
package owns no Postgres, routes, auth or Project/Work concepts.

- Hold no document, room copy or room-derived state between calls. Every call reads the room
  fresh through `AgentEditRooms.readRoom` and frees that copy at the call's end; a reply's
  accepted mutations live in the `ReplyMutations` the host's reply owns. The caches it does keep
  are keyed by node and weak, so a freed document takes its entries with it.
- Every write lands through `AgentEditRooms.save`, inside the host's command: the batch and its
  `AgentWriteRecord` commit together. Durability comes from the host's commit, never from what
  reached a room.
- Reporting is best-effort and never changes what a save keeps.
- Attribution comes from the host per interaction, never from session-lifetime snapshots.
- `@meridian/agent-edit/diff` loads in the browser and imports no host code.

Contracts and architecture: [.context/CONTEXT.md](.context/CONTEXT.md).

Changing document writes or review grouping? Run `pnpm test:probes loro-write lowering change-grouping`.
