# domains/projects — project and Work contracts

Work lifecycle is in the [archive and delete][archive], [write-key][fence] and [pending count][count] rules.

## Space membership

`space_members` is the access record. The project route and its adapters use
`requireSpaceRole` or the matching SQL membership predicate: read covers viewing
and export, edit covers changes and starting a chat, and only owner can manage
members, issue invites, transfer ownership or delete the Space. Comment currently
has the same document and tree permission as read.

The project insert trigger creates the first owner in the same statement. Ownership
transfer changes both membership rows and `projects.user_id` under the Space's
write key. The owner row, not that pointer, confers owner access. Member removal,
downgrade and transfer send a per-member file-access notification on commit.

Invite responses return the token only at creation; PostgreSQL stores its hash.
Acceptance claims a live, unrevoked invitation under the same Space key and checks
any email binding against the signed-in user's stored email. The wrong email
returns 403 only while the invitation is still active. A higher membership role
survives acceptance.

## New-account bootstrap

An account that owns no live non-personal Space gets one at sign-in: the project, its locked No Work, its
starter folders and its first `Chapter 1` commit in one transaction. The bootstrap
(`adapters/drizzle-project-bootstrap.ts`) makes the project through the project repository's
`create` without a title so it gets the same default title as any untitled project. Bootstrap
takes the account and new project write keys, rechecks for a live project and seeds the chapter. Authenticated entry asks
"owns a live project" lock-free (`ensureDefaultBootstrapReady`), and only an account without one
enters the locked bootstrap: running it on every request made the warm path pay for work it no
longer needed. So after the writer deletes their last project, the next sign-in makes another.
Each account also gets a private Personal Space with a No Work row at sign-in.
The partial unique index and provisioning transaction make concurrent attempts
converge on the same complete Space. The Personal Space cannot be deleted or
shared. It does not replace the starter Book, and `./mf --project default` chooses
the oldest live non-personal Space. The separate account list stores account
configuration and Agents, not personal writing files. A failed Book seed leaves
the Book bootstrap to a later request.

## Space library counts

The list counts Live documents on each Space’s own tree, including Unfiled. It leaves out Trash,
Work-only versions, Scratch, uploads, the `.agents/` folder and documents in other Spaces. It adds the word
counts from the existing block index, not a read of each document room, so a count follows the
index when typing is still being saved.

## Work catalog counts

The Work catalog reads pending document and folder counts in one batch for active named Works.
It counts the Work's own Space and its current attachments the writer can read. Shared stored
counts cover only the Work's own Space.

## Work operations

Archive only changes `archivedAt`; it never changes the AI-owned status text.
Delete enqueues no Work context, since its chats go with it; update, archive,
and restore do.

Work mutation refusals map in one place, `lib/work-http.ts`, and the app's copy
for each code in `client/query/work-update-failure.ts` changes in both places or
neither.

## Lifecycle contracts

Lifecycle writes take the project key and publish `{ workId }` through
`FileAccessChanges` in the same transaction so Scratch, Uploads, and the documents only the Work
has reconnect at their new access level.

Work deletion marks primary chats and result rows with `deletedByWorkId`; restore clears
exactly the rows marked by that deletion. Scratch list access follows the Work or lineage;
deletion writes no tree nodes. The lists and drafts remain until purge, so restore finds them.
Purge ends the Work's drafts through collab's Discard, which settles every pending record of
the Work (`collab/.context/press.md`, "Work purge"); the documents it drafted are then in no view
and context retention releases them after its window. Purge also deletes documents owned by
the Work's Scratch lists before dropping those lists.

Delete, restore, archive and unarchive take the project key. An
admission into either list checks whether the destination Work is open, even if
its draft has not yet staged a change in that list.

Work delete ends the affected chats in its transaction (`stopThreads`).
Delete, restore and purge read the chat tree under the project key and lock
its chat rows parents first. Spawn and Work rebind take that key too, so
membership cannot change between discovering the tree and writing it. Purge
also disposes the active drafts of the lineages it deletes. Restore clears
only the deletion markers the Work placed.

[archive]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/lifecycle.md#archive-stops-new-sessions-not-arrived-writes
[fence]: ../../../shared/.context/write-keys.md
[count]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/room-concurrency.md#pending-counts-announce-only-when-they-move
