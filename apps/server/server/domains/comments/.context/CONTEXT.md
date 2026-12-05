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

The Draft ID names the comment view. The holder's tree list can belong to
No Work even when the editor binds a Work fork. Do not send that list's
Work ID as the draft owner.

The Space feed sends a lossy comment-read hint after a comment room saves,
a command changes comment placement, or a saved chapter gains or loses a
comment link. Do not infer saved ownership from an editor transaction. A
Draft hint follows catalog visibility. It carries no thread content; every
refetch still reads the requested view under file policy. The chapter list
takes one anchor snapshot of its holder. Only a nearby comment with a matching
`about:` needs an inbound search: a moved link beats its old `about:`.

Each chapter lists the comments it links to in the selected view. Operations
that need one owning chapter use the lowest document ID if several link to it. The Live link projection
narrows the search; it does not replace a Draft fork or an uncertified Live room.
With no link, resolve the file's `about:` relative to the directory containing
the nearest `.comments/` folder. Never re-link from `about:`.

```mermaid
stateDiagram-v2
  NotInText --> Anchored: Chapter links to file
  Anchored --> NotInText: Last chapter link removed
```

Unlinked threads keep the original words when they are known. A whole-chapter
comment has no quote.

Delete records the Trash placement before unwrapping its links, in one
transaction under the Space's write key. The receipt keeps the removed
spans on the server, keyed to that view and Trash delete ID. Immediate
Undo rewraps only matching blocks and never takes over a new link.
Restoring from general Trash does not replay the receipt.
