# Link following — reference depth

[`core/editor/links/.context/CONTEXT.md`](../../../core/editor/links/.context/CONTEXT.md) says
what a link means before it reaches this module. The ladder of local answers is
`resolveStoredLink` over `project-link-catalog.ts`.

## Resolving

A resolver answers locally from the complete index. In a draft it uses a known
Live settlement when the index can show that target. Otherwise it asks the
server rather than guessing which document the path reaches. Both views batch up to
200 questions. A provisional local answer stands unless the server says gone or another
document. A failed request keeps it and fails only the questions it carried.

A folder the index doesn't hold, including another Work's Scratch, asks the server. Opening
still finds a folder by identity, so a move or rename after the link was written opens its
current location.

Every project wake hint that can change what a link reaches (a draft, the sources) advances `link-resolution-epoch`, which registers a new resolver
generation even when the changed tree isn't one this surface loads. That is how a deleted
folder in another Work turns dashed without a reload. Focus and network return recheck after
15 seconds as a missed-wake fallback.

The address answers apply one rule (`matchDocumentPath` from
`@meridian/contracts`, beside `resolveDocumentHref`, through
`indexedDocumentAt`): the first of `addressCandidates` that names a document (the
exact path, then its alias), else the path with its final extension omitted when exactly one
document fits. Only links omit the extension; the tree's `findPath` does not. Addresses are unique, so there is no "several documents" answer.

**A settlement is a fact the client keeps.** The resolve endpoint marks an ahead ref's answer
`settled: true` for Live settlement only. A draft binding never enters this memo. The resolver records it in the
account's memo (`AccountLifetime.linkSettlements`), shared by every surface in the same
project and resolution epoch. A new epoch drops old settlements because Undo can
return a target to its draft. Only Live reads can teach settled `gone`, which
means "settled, identity unknown" and does not name a target. A settled document
answer teaches its ID whether the caller reads a draft or Live. From then
on the ref is answered like `doc:<id>`, never by its address, so a renumber that puts another
document at the old address never draws or opens it.

A bound document absent from the local tree asks the server whether it has a
successor. `LinkSettlements` keeps the learned identity (or no succession) for
the current tree revision and resolution epoch. The answer cache keeps a resolved location for
the holder's scope: the same successor can be mounted from one Space and
unmounted from another. An original that is live in the tree wins over the memo,
so Trash Restore changes the target without changing the link. Unmounted
answers carry a Space ID and title separately from the model's spelling.

An ahead ref not known to be settled asks the server, because settlement is server state.

`baseUri` is the URI of the document holding the link. Without one a relative target isn't
asked (a null answer, cached as a failure): an unasked question must not render as a missing
document. A document holder also sends `holderDocumentId`, so the server pins that identity
rather than treating a null or stale `baseUri` like a chat's location.

`workId` is the Work row id, including No Work. In the Editor it is the holder's projected
location `workId` for Scratch and Uploads, and the project's No Work row otherwise; `baseUri`
isn't parsed to infer it. Contextual Scratch uses either `rootThreadId` for a lineage or
`workId` for a Work, never both. Contextual Uploads uses the scope's `chatId`; a holder
with no chat can only resolve a target that names its upload chat.

The follow dialog names a lineage by its first chat's title and drops the address tooltip, so
the handle never shows.

## Resolution scope

`{ projectId, workId, draftId, rootThreadId, chatThreadId, baseUri, holderDocumentId }` plus the index's `revision` and resolution epoch is
the complete input to every question. The registration effect is keyed on exactly those and
reads none of them through a ref.

The effect's cleanup unregisters in a microtask. React runs the cleanup and the next
registration in one commit, and an immediate unregister would leave no live generation for a
pending click to be carried into.

| Contract | Why |
|---|---|
| A scope change re-registers the resolver | `registerResolver` forgets every answer and failure in one step. The alternative, a scope key inside the cache, is a second invalidation concept for one rule. |
| A tree change is a scope change | A link is spelled the same after a create, move or delete, and its old answer is a door onto the wrong document. Nothing else in the app invalidates this cache. |
| Nothing here remounts the editor | Destroying a collaborative editor and its UndoManager to change a resolver is the expensive way to invalidate a cache. |
| A base URI arriving is a scope change | A relative link asked before the tree settles lands in the `failed` set, which the automatic `request()` path then skips forever. Re-registering clears it. |
| A click survives a registration | A `resolve()` waiter whose generation retires is asked again in the new one, so a rename during a follow opens the right document. |

One rename re-asks every internal link in the open document. That is bounded by the batch
endpoint: one scan is one request of up to 200 links, four batches at most in flight.

## What a follow does

An abort only stops a follow before it opens: `LinkDestination` takes no signal, so once the
procedure decides to open, the navigation completes. That makes an unmount abort safe in the
Editor, where a follow in the current pane replaces the editor that asked.

- A newer follow aborts the previous one, because the pane can only go one place.
- Dismissing a checking dialog aborts that follow only.
- Unmount, a different cache, a project or Work change, and the surface hiding abort everything
  in flight.

A `"pending"` scope knows the project and not the Work, so a click waits (`scopeReady`) and is
asked once the real scope registers. A pending scope becoming known doesn't abort; a known Work
changing does. A follower with no scope does nothing, because asking would report a failure
about a question nobody could ask.

Follows on one surface share its reporter, so the follower records which follow owns the shown
outcome, and a follow's `clear` is a no-op unless it still owns it. Without this, a background
follow opening would wipe the pane follow's checking dialog.

`dismiss()` aborts the owner if it is still asking, then clears. `retry()` makes the new follow
the owner before it says anything, so a fast answer clears the failure it replaces. A dismissal
is never inferred from the store clearing, because the procedure clears right before it opens.

There is no browser-tab disposition: the pane holds a live collaborative session, and a second
window costs the writer their place.

## Creating from the offer

`useCreateLinkedDocument` makes the document at exactly the missing address. It finds the deepest
existing folder of the address in the scheme's tree and appends, to the list's copy, a folder
record for each missing name and then the document's. The records are in the copy at once, so the
document opens before the server has seen them. A refused action (read-only, no list) stays on the
dialog; a server refusal lands on the document. Nothing about the link changes on creation: the
arrival settles its ahead ref server-side, and the new tree is a new resolution generation.

## The document index

`useLinkableDocuments` walks the project's list, which the app already holds, so it costs no
request. `linkableScopes` names the owners a contextual address resolves in on the server. A
lineage scope has two owners in one index: Scratch reads with the lineage and Uploads with the
chat. A scheme the surface owns no source for (Uploads outside a chat) has an empty tree, and
completeness is the list's, so it never holds the index back.

A Work-qualified URI outside the selected Work, or another lineage's, is outside the index and
always asks the server.

`revision` is content (each document's id and URI), not an object identity or a counter. An
identity-based revision would drop every answer on a poll that changed nothing, and a counter
would restart on remount and claim a change that never happened.
