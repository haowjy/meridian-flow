# Account state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [account lifetime](../account-lifetime.ts)
- [provider boundary](../account-composition.tsx)
- [session expiry](../session-watch.ts)

## Account lifetime

One abort signal fences the document registry, opener and account-scoped fetches.
Releasing a hold still works during closing so an unmount can't leak it. An open
interrupted by close is teardown, not failure
([document binding](../../../features/project/context/.context/state-machines.md)).

```mermaid
stateDiagram-v2
  [*] --> open
  open --> closing: sign-out or an account switch aborts epochSignal
  open --> closing: the sign-in ended elsewhere (the count moved, or the server refused a request for another account)
  closing --> closing: the close fails; the next close tries again
  closing --> closed: the registry's close retires every session
```

- **Deliver before deleting.** The mounted account delivers stored copies without
  reopening their documents in the UI. The menu and `/logout` both use
  `clearForSignOut`: wait for the server's saved mark, abort the lifetime, then
  delete every copy. No yield between the final synchronous check and abort.
  The wait includes open and stored copies across tabs and allows the server's
  maximum save debounce. Retry preserves unsent copies; a transport that can
  never deliver doesn't block sign-out. A final refusal or purge can delete a
  copy independently; closing alone cannot.
- **Other tabs let go; the initiating tab deletes.** The shared sign-out count
  fences new copy opens; document copies hold a shared Web Lock until retirement,
  and deletion uses an exclusive lock. Tree copies have no such lock. Tabs that
  hear the count settle their open copies, not stored ones (which would race
  the owner's deletion). Recheck on mount and back-forward-cache restore, which
  may have missed the storage event. A full localStorage can hide the count;
  request account checks still prevent cross-account writes.
- **Name the sending account, not whoever holds the cookie now.** HTTP, upload
  XHR, thread sockets and room joins all send the lifetime's internal account ID.
  A refusal for the wrong account ends the named lifetime without rejecting its
  chat journal or replaying its commands as the new account. SSR/bootstrap reads
  and auth-account discovery don't have a lifetime. Don't put the header on storage
  or pasted URLs; that would require a cross-origin preflight.
- **Sign-out is fenced at the provider too.** The full-document `/end-session`
  request names the WorkOS user of the closing lifetime. The server ends the
  session only on a match, so a stale tab can't sign a new user out. Use the
  lifetime's ID, not the current AuthKit hook.
- **A different account's copies are deleted unread.** This trades unsent words
  for privacy on a shared browser. A signed-out browser deletes all copies only
  after the session check confirms sign-out; a failed refresh or provider outage
  is not sign-out. Recovery via `/logout?return=` never ends a newly restored
  session. Reconnect checks without reloading, and AuthKit's automatic expiry
  reload stays disabled because a network error must not destroy an offline editor.
