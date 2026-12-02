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

A signed-in reader's account name takes precedence on public comments; for
guests, a token label is only a fallback when the reader leaves the name blank.
Public comments belong to the current snapshot, and a reply must name a parent
on the same target, snapshot and item. Authors see comments from every release.
The public transport limits reads and writes by client IP and, for bearer
links, token ID. Locally the route uses the socket address. The deployed
server is private and uses the client address set by locked ingress, never
the client's `X-Forwarded-For`.

Reader pages must not pass bearer URLs to third parties in a referrer, and must
treat frozen Markdown as untrusted content. The asset route sets `nosniff` and a
sandbox CSP; that is not a sanitizer for Markdown the UI renders itself.

## Play Sessions

The first request for a web game reads `/game/manifest` beneath the public output
URL. The manifest names the current snapshot, one HTML entry item, and the
captured paths and URLs of code, data documents and binary assets. Use the
published `config.entryPath` if present; otherwise try `app/index.html`,
`index.html`, then the first HTML code document in tree order. Classification
uses the frozen document filetype, not the filename alone: a stored HTML
attachment never becomes code. Document URLs return JSON with `item.markdown`,
not executable content. The URLs name the snapshot so a republish between
manifest and file requests fails the old request rather than mixing releases.

The player host fetches those files and loads untrusted code in an iframe with
`sandbox="allow-scripts"` and no `allow-same-origin`. Keep bearer URLs, auth
cookies and save credentials outside the frame. Use a host-owned postMessage
bridge for saves; the frame doesn't call the session API.

POST `/play-sessions` to create a web-game session. A guest gets a random
`playerToken` once; store it alongside the ID and send it in
`X-Play-Session-Token` on GET and PUT to that session, never in a URL. Signed-in
sessions require the original account instead. PUT replaces the JSON object
in `{ state }`; the 64 KiB limit is measured after JSON serialization in UTF-8.
State must fit JSONB: no NUL or unpaired surrogates, and at most 256 nested levels.
The save still belongs to its original snapshot after republish; the host must
compare snapshot IDs before loading it into a newer game.

Roleplay uses POST and GET `/roleplay/sessions` and POST
`/roleplay/sessions/:sessionId/turns` with `{ message }`. All require sign-in
and the session endpoints check the player. A successful turn returns
`{ turns, stateDelta }`. Delta fields replace the corresponding character,
inventory or world delta in that Play Session. The runner checks before billing
that the new turn can fit. It drops the oldest exchanges to stay within 64 KiB;
if the latest exchange cannot fit by itself, it skips the optional model delta
and shortens the reply if needed. The tool list, read and search
queries are scoped to the session's original snapshot even after republish.
The model uses Flow's normal gateway and credit reservation/settlement, with
the player as payer and the Play Session ID in usage metadata. It has no Chat,
Work, drafts or tools that change canon. See the [turn lifecycle](state-machines.md).

A session credential is not an Output credential. In addition to session
ownership, every request rechecks that the public slug or token resolves to an
active release of the same target and kind. Play routes have IP, Output token
and player quotas. An account deletion does not turn an account-owned session
into a guest session.

## Video bundle

Both the author and public `bundle.zip` routes stream the published snapshot.
Authors need a read role on the Space; public downloads use the same slug or
token checks as readers. Neither route rebuilds or republishes a release.
The root `manifest.json` describes the actual archive paths in snapshot tree
order, including episodes, scripts, storyboards, all documents and assets, and
the captured mounted World versions. The archive restores the Markdown suffix
that tree addresses omit. It reserves `manifest.json` and uses the same
portable naming and ZIP streaming code as project export. Each binary is read
from its snapshot-owned key, never the live file's key.
