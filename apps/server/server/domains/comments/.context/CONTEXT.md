# Comments

The HTTP routes and the model's `comment` tool use the same service. The
[wire contract](../../../../../../packages/contracts/src/comments.ts) uses
UTF-16 offsets within Loro text blocks, counting an inline atom as one
unit. Only text that can take a link is marked. Existing ordinary links
keep their mark. The editor gets the existing comment ID when a selection hits
a comment link; the model's `add` posts a reply to that thread instead.

A comment collaborator's file grant is read-only. The Space's comment
role authorizes the service to change the comment's sidecar and the
holder's link marks, never to replace holder text. Drafts need edit
authority. A comment collaborator can delete only a comment whose
creator ID the service recorded; a YAML author name grants nothing.

The Draft ID names the comment view. The holder's tree list can belong to
No Work even when the editor binds a Work fork. Do not send that list's
Work ID as the draft owner.

The Space feed sends a lossy comment-read hint after a comment room saves
or a comment command changes placement without writing to that room. A
draft hint follows catalog visibility. It carries no thread content; every
refetch still reads the requested view under file policy. The chapter
list returns full threads from the selected comment rooms and takes one
anchor snapshot of their shared holder.

The certified Live index can disappear when there is no Live path.
Keep the owner ID on the comment document so renames, draft creation,
and Trash do not rebind it by filename. Copy and Extract write the
new owner ID and keep the original attachment metadata, but not the creator grant. The YAML `about` field
is a filename hint for exports and imports.

Delete records the Trash placement before unwrapping its links, in one
transaction under the Space's write key. The receipt keeps the removed
spans on the server, keyed to that view and Trash delete ID. Immediate
Undo rewraps only matching blocks and never takes over a new link.
Restoring from general Trash does not replay the receipt.
