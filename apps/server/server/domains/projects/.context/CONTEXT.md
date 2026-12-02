# domains/projects — project and Work contracts

Work lifecycle is in the [archive and delete][archive], [write-key][fence] and [pending count][count] rules.

## New-account bootstrap

An account with no live project gets one at sign-in: the project, its locked No Work, its
sources and its first `Chapter 1` commit in one transaction. The bootstrap
(`adapters/drizzle-project-bootstrap.ts`) makes the project through the project repository's
`create` without a title so it gets the same default title as any untitled project. Bootstrap
takes the account and new project write keys, rechecks for a live project and seeds the chapter. Authenticated entry asks
"has a live project" lock-free (`ensureDefaultBootstrapReady`), and only an account without one
enters the locked bootstrap: running it on every request made the warm path pay for work it no
longer needed. So after the writer deletes their last project, the next sign-in makes another.
No project is special: the home folder (`~`, `user://`) is the account's own source, made with
the account by a trigger, not a source of the first project. A failed seed leaves the account
without a project for a later attempt and doesn't fail the request that found it. `./mf
--project default` reads the oldest live project from `GET /api/projects` and has no route that
re-enters the bootstrap.

## Project library counts

The list counts Live documents in Manuscript, Knowledge and Unfiled. It leaves out Trash,
Work-only versions, Scratch, uploads, Agent files and the account's Your files. It adds the word
counts from the existing block index, not a read of each document room, so a count follows the
index when typing is still being saved.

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

Work deletion marks primary chats, result rows and the Work's context sources with
`deletedByWorkId`; restore clears exactly the rows marked by that deletion. A source's end is
its row's: the cascade writes no node, because the project's tree list is the only writer of
node rows and its replay follows the source. Drafts and their drafts remain until purge, so
restore finds them. Purge ends the Work's drafts through collab's Discard, which settles every
pending record of the Work (`collab/.context/press.md`, "Work purge"); the documents it drafted are then in no view and
context retention releases them after its window. Purge also deletes the documents of the Work's own nodes before
their source rows go (the nodes follow the sources by foreign key).

Delete, restore, archive and unarchive take the project and account keys. An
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
