# Comments

The HTTP routes and the model's `comment` tool use the same service. The
[wire contract](../../../../../../packages/contracts/src/comments.ts) uses
UTF-16 offsets within Loro text blocks, counting an inline atom as one
unit. Only text that can take a link is marked. Existing ordinary links
keep their mark; hitting a comment link returns that comment's ID.

A comment collaborator's file grant is read-only. The Space's comment
role authorizes the service to change the comment's sidecar and the
holder's link marks, never to replace holder text. Drafts need edit
authority. A comment collaborator can delete only a comment whose
creator ID the service recorded; a YAML author name grants nothing.

The certified Live index can disappear when there is no Live path.
Keep the owner ID on the comment document so renames, draft creation,
and Trash do not rebind it by filename. Copy and Extract write the
new owner ID and do not copy the creator grant. The YAML `about` field
is a filename hint for exports and imports.

Delete records the Trash placement before unwrapping its links, in one
transaction under the Space's write key. The receipt keeps the removed
spans on the server, keyed to that view and Trash delete ID. Immediate
Undo rewraps only matching blocks and never takes over a new link.
Restoring from general Trash does not replay the receipt.
