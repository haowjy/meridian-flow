# Project and Work contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Space access](../project-access.ts)
- [Space visibility](../../../shared/space-visibility.ts)
- [account bootstrap](../adapters/drizzle-project-bootstrap.ts)
- [membership](../adapters/drizzle-space-sharing.ts)
- [Work access](../work-access.ts)
- [Work removal](../delete-work.ts)
- [purge](../adapters/drizzle-work-purge.ts)

## Space membership

Membership, not `projects.user_id`, confers access. Update the pointer and
membership together under the Space key; publish file-access invalidation
when changing a member's grants. Invites store a hash and disclose the token
only at creation. Under the same key check expiry and email, and preserve
any higher role the invitee already has.

## New-account bootstrap

The starter Book, No Work and Book template contents commit together. Check for a live
non-personal Space without locks on the warm path, then recheck under the
account and new project keys before creating one. A failed seed leaves the
bootstrap for the next request. Deleting the last Book lets the next sign-in
create another; the private Personal Space is provisioned with the account,
cannot be shared or deleted, and doesn't count as a Book.

## Counts

Space library counts are from the owned Live tree, excluding dot entries,
mounted Spaces and Work-only changes. Word counts follow the block index,
not open rooms. Work catalog counts additionally cover readable attachments;
stored shared counts cover only the Work's own Space.

## Work operations

Archive doesn't change the AI-owned status text. Delete queues no context
notice because its chats go with it. Keep mutation codes in [`lib/work-http.ts`](../../../lib/work-http.ts)
and app failure copy in sync.

## Lifecycle contracts

Use the [project key][fence] and publish file-access invalidation in the
lifecycle transaction. Delete and restore mark or revive only that Work's
cascade; independently trashed chats stay trashed. Work deletion doesn't
write tree nodes. Lists and drafts survive until purge so restore can find
them; purge uses Collab's Discard and releases owned Scratch before dropping
its lists.

Delete settles affected runs in the same transaction. Delete, restore and
purge discover chat membership under the project key and lock parents first.
Spawn and rebind use that key too; otherwise the set discovered could differ
from the set affected. Admission checks whether the destination is open even
when no draft changes are staged there. See [archive][archive] and
[pending counts][count].

[archive]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/lifecycle.md#archive-stops-new-sessions-not-arrived-writes
[fence]: ../../../shared/.context/write-keys.md
[count]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/room-concurrency.md#pending-counts-announce-only-when-they-move
