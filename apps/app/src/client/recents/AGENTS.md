# client/recents

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [device recents](store.ts)
- [record a presented document](../../features/project/context/use-record-opened-document.ts)
- [server recents](../query/useRecentDocuments.ts)

Device-local account continuity for recently opened documents. It is not a cache
or sync engine.

- Write an open before its server request. Rank by the later `openedAt`, so the
  server's batching interval can't reorder this device.
- Keep one account bind epoch for the cached list. Don't grow this into item
  revisions or an acknowledgement protocol.
- Local drafts reopen through their empty-path handle, not a fabricated path or
  by-ID opener. Don't store Work identity.

Depth: [.context/CONTEXT.md](.context/CONTEXT.md).
