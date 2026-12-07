# Account recents

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [device recents](../store.ts)
- [record a presented document](../../../features/project/context/use-record-opened-document.ts)
- [server recents](../../query/useRecentDocuments.ts)

- The record stores the document locator, not a second tree. Resolve the current destination when opening it. A trashed or purged document is hidden by resolving against the tree list, not deleted from the record;
  a rename updates the existing row without making it more recent.
