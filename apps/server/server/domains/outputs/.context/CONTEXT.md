# Outputs

An Output Target names which live tree nodes to publish and how readers get in.
The target is mutable; each release is a new Space Snapshot. Changing the
selection or editing Live does not change the release a reader sees.

## Publish

Publish replays the stored live tree and the selected mounts' live trees in a
short repeatable-read transaction. An explicitly selected detached mount fails
the publish, as does any included mount the publisher cannot read. Traversal
omits Trash, the reserved root subtrees, and nested mounts. Selecting one
document retains its ancestor folders in navigation without selecting siblings.

The builder closes the inventory transaction before reading Collab and copying
objects. The inventory and each document cut have their own recorded Loro
versions; a snapshot is not a cross-room lock. Competing publishes take the same
Space write key before assigning a version and committing. The commit rechecks
membership, mount attachment, selection and source document availability; it
inserts the snapshot and items and advances the target pointer together. The
pointer is indexed rather than a reverse foreign key, so snapshot rows can
cascade from the target without a cycle. Readers only follow the pointer to a
snapshot belonging to that same target. A failed publish attempts to delete
any objects it staged; a process crash before commit can leave those objects
unreferenced.

Collab receives a prebuilt `SnapshotLinkScope`, never a live holder. Only
included items, their predecessor identities, and ahead refs settled to those
identities can spell an internal destination. External HTTP(S) links and
same-document anchors still work. Excluded destinations serialize to `#` and
contribute to the snapshot's excluded-link count. Assets are copied to
`outputs/<snapshotId>/<itemKey>`; dropping a live object cannot break a release.

## Reader and interactive clients

The [wire contracts](../../../../../../packages/contracts/src/outputs/index.ts)
use UUID item keys that remain stable when a node is renamed. Resolve Markdown
destinations like `../items/<itemKey>#scene` and `../assets/<itemKey>` against
the current item's API URL, not the browser page URL. Use the navigation's
`segment` sequence when a consumer needs the captured virtual path. Navigation
can show the same mounted item more than once without copying its bytes twice.
Tracked code such as HTML, JavaScript and CSS lives in document items as text;
the asset route is only for object-backed files.

All public endpoints start at `publication.resolve(credential)`. A public slug
is not a private credential. Unlisted and invite tokens are bearer secrets with
different kinds, checked against the target's current access. Email is author
metadata, not a second login requirement. Changing access revokes existing
tokens. A token's plaintext is returned at creation only. The resolver rejects
deleted Spaces and revoked, unpublished or expired links; public response
bodies omit author-only inventory and user identifiers. Interactive consumers
read items with `publication.item` / `publication.items` from the authorized
snapshot, never from Live.

Public comments belong to the current snapshot, and a reply must name a parent
on the same target, snapshot and item. Authors see comments from every release.
The public transport limits reads and writes by client IP and, for bearer
links, token ID. Locally the route uses the socket address. The deployed
server is private and uses the client address set by locked ingress, never
the client's `X-Forwarded-For`.

Reader pages must not pass bearer URLs to third parties in a referrer, and must
treat frozen Markdown as untrusted content. The asset route sets `nosniff` and a
sandbox CSP; that is not a sanitizer for Markdown the UI renders itself.
