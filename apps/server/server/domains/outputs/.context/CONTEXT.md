# Output contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [publish](../publication.ts)
- [snapshot inventory and content](../snapshot-builder.ts)
- [player state](../interactive/play-sessions.ts)
- [roleplay execution](../interactive/roleplay-runner.ts)
- [video output](../video-bundle.ts)

An Output Target chooses what and how to publish. A release is an immutable
Space Snapshot; editing Live or changing the selection doesn't change a
published release.

## Publish

Close the repeatable-read inventory before loading Collab cuts or copying
objects. The inventory and document cuts have their own versions; a release
is not a cross-room lock. Recheck selection, access and source availability
under the Space key, and commit the release with its pointer. The pointer is
indexed rather than a reverse FK to avoid a cascade cycle; readers check
that it belongs to the same target.

Use an isolated link scope. Only included identities, their predecessors and
ahead refs settled to them can point inside the snapshot. Don't resolve links
against Live after capturing the inventory. Dot entries stay out of releases,
even when selected. Unwrap links to writing comments and notes without
counting them as excluded links; use the stored href when the inventory
doesn't know the target. Leave leading front matter out of published prose.
Space archives still preserve these writing files, links and metadata.
Copy assets into snapshot-owned keys so releasing a live object cannot break
publication.

## Reader and interactive clients

Resolve relative item and asset links against the item's API URL, not the
browser page. Navigation can show the same mounted item twice without
copying it twice. Text code remains a document item; the asset route is for
object-backed files.

Run public endpoints through `publication.resolve`. Unlisted and invite
tokens are bearer secrets, not email login. Do not leak them in referrers or
expose author or account metadata. Token label is only a fallback for a guest
comment's blank name. Comment parents must share target, release and item.
Use the address from locked ingress only on the private deployed server.

Treat frozen Markdown as untrusted: the asset route's sandbox CSP and
`nosniff` don't sanitize Markdown rendered elsewhere. The reader uses the
shared Markdown parser so escaped URL text doesn't turn back into a link.

## Play Sessions

The game manifest pins one release; include its ID in file requests to
prevent mixing releases across a republish. Frozen filetype distinguishes
code from a stored HTML attachment. Run game code in an iframe with
`allow-scripts` but without `allow-same-origin`. Keep bearer links, session
credentials and auth cookies in the host; the frame saves via a message bridge.

A save stays pinned to its original release; compare IDs before loading it
in a newer game. A Play Session credential never replaces the Output
credential. Check session ownership and active access to the same target and
kind on every request. An account deletion doesn't turn its session into a
guest session.

Roleplay reads only its pinned snapshot, even after republish. The player pays
through ordinary holds; the runner checks that a turn can fit before charging.
It has no Chat, Work, drafts or tools that change canon. See the
[turn lifecycle](state-machines.md).

## Video bundle

Export only the published snapshot; the bundle does not republish. Its
manifest names actual ZIP paths, not live tree addresses, so reserve its name
during archive naming and read binaries from snapshot-owned keys.
