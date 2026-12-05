# Comments

The HTTP routes and the model's `comment` tool use the same service. The
[wire contract](../../../../../../packages/contracts/src/comments.ts) uses
UTF-16 offsets within Loro text blocks, counting an inline atom as one
unit. Only text that can take a link is marked. Existing ordinary links
keep their mark. When a selection hits an existing comment link, both the
editor and the model add the new text as a reply to that thread.

A comment collaborator's file grant is read-only. The Space's comment
role authorizes the service to change the comment's sidecar and the
holder's link marks, never to replace holder text. The same rule applies in
Live and Drafts. A comment collaborator can delete only a comment whose
creator ID the service recorded; a YAML author name grants nothing.
For display only, a signed-in writer's ID travels with their name:
`authorUserId` in front matter and an optional ID after the date in the
reply header. Compare IDs, not names: two writers may share a name
or have none. A reply without attribution never inherits the thread creator.

The model's `comment` tool records the chat that made each write, including
when Add becomes a reply. The opening comment uses `authorThreadId` in
front matter. An Agent reply ends its header with
` · authorThreadId: <uuid>`; the label distinguishes the chat ID from a
writer's bare ID in the same position. Both fields are optional. The chat
ID grants nothing: the card links only to a chat the writer can open.

The Draft ID names the comment view. The holder's tree list can belong to
No Work even when the editor binds a Work fork. Do not send that list's
Work ID as the draft owner.

The Space feed sends a lossy comment-read hint after a comment room saves,
a command changes comment placement, or a saved chapter gains or loses a
comment link. Do not infer saved ownership from an editor transaction. A
Draft hint follows catalog visibility. It carries no thread content; every
refetch still reads the requested view under file policy.

A comment has one owning chapter in the selected view. If the chapter named by
`about:` links to the comment, it keeps the comment even when another chapter
copies the passage. Otherwise the linking chapter with the lowest document ID
owns it, so a passage moved to one chapter takes its comment along. With no
link, `about:` is the fallback. Resolve it relative to the directory containing
the nearest `.comments/` folder; never re-link from it. A non-owner shows the
linked words as plain prose.

Chapter reads, delete cascades, and chapter copies start with the target
chapters' own links and ancestor `.comments/` folders, not the whole Space. The
Live link projection narrows the search for other links; it does not replace a
Draft fork or an uncertified Live room.

```mermaid
stateDiagram-v2
  NotInText --> Anchored: Chapter links to file
  Anchored --> NotInText: Last chapter link removed
```

Unlinked threads keep the original words when they are known. A whole-chapter
comment has no quote.

Delete records the Trash placement before unwrapping its links, in one
transaction under the Space's write key. The receipt keeps the removed
spans and their chapter on the server, keyed to that view and Trash delete ID.
Undo uses the recorded chapter: after delete unwraps its links, a surviving copy
in another chapter is not a reason to restore there. Undo rewraps only matching
blocks and never takes over a new link.
Restoring from general Trash does not replay the receipt.
