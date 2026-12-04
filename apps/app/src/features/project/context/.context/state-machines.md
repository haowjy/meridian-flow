# Project context state machines

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Live binding state](../use-live-document-binding.ts)
- [document admission](../ContextDocumentHost.tsx)
- [host lifetime](../DocumentHost.tsx)

## Live document binding

One host's hold on an open document (`LiveDocumentBindingState` in
[`use-live-document-binding.ts`](../use-live-document-binding.ts)). A host is a pane that shows a document. It asks the opener
(`ProjectDocumentLiveOpener`) to admit the document's room, then binds the admission: the
room's session plus a `release()`. The room is the document's Live room, or on a draft page the
draft's fork room (`draftId`), whose session the registry builds over the Live one. A draft-only
page opens that fork over empty Live. Admission checks the requested draft's replay if Live
doesn't hold the document; it doesn't wait for the review list. Apply keeps the binding
`opened` in Draft. A switch to Live or a return from Live to a draft opens the new room.

```mermaid
stateDiagram-v2
  [*] --> absent: no document id
  [*] --> opening: a document id
  absent --> opening: a document id arrives
  opening --> opened: the document is admitted and this host binds it
  opening --> failed: unavailable, or the open threw
  failed --> opening: retry
  opened --> opening: the document id or the draft changes
  opening --> absent: the document id is cleared
  opened --> absent: the document id is cleared
  failed --> absent: the document id is cleared
```

- **Leaving `opened` releases the binding**, and an open that finishes after its effect was
  torn down releases what it bound instead of publishing it. A binding that is never released
  keeps the document's room alive.
- **A cancelled open is not a failure.** Account shutdown cancels opens without aborting the
  effect, and the state stays `opening` through teardown.
- `failed` keeps the reason the opener gave, so the surface can tell "not available to you"
  from "could not be opened".
