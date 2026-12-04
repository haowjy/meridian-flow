# client/chat-submissions

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [durable journal](store.ts)
- [delivery and settlement](driver.ts)
- [account ownership](owner.ts)
- [stored composer words](composer-document.ts)

The account-stamped journal of unresolved chat submissions: the local witness
that lets a reload reconcile or replay a displayed send
([send lifecycle][send]). `owner.ts` is the sole owner of writer rows, attempts,
recovery status and draft transfer; a second presentation owner lets panes
disagree about one row.

- Bind with `setUser(accountId)` only. Another account reads nothing, and
  switching accounts away and back keeps the first account's records.
- Persist the exact validated authoring snapshot (blocks, references, skills,
  creation inputs). Replaying from text alone loses references.
- `composer-document.ts` is the composer's draft model and `composer-drafts.ts`
  its per-chat session drafts; the model's rules are in
  [the composer's AGENTS.md](../../features/chat/composer/AGENTS.md).

Contracts: [`.context/CONTEXT.md`](.context/CONTEXT.md).

[send]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/composer-and-queue.md
