# Output contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [publish](../publication.ts)
- [snapshot inventory and content](../snapshot-builder.ts)
- [player state](../interactive/play-sessions.ts)
- [roleplay execution](../interactive/roleplay-runner.ts)
- [video output](../video-bundle.ts)

Output Target and Release rules live in
[Releases](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/outputs/releases.md)
and [Play and Export](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/outputs/play.md).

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
publication; for browser-rendered outputs, copy the stored preview of images
the browser cannot draw natively (e.g. HEIC, TIFF) so readers can render them,
while downloadable bundles (`video-export`) copy the original bytes.

## Reader and interactive clients

Resolve relative item and asset links against the item's API URL, not the
browser page. Copy a mounted item once, however often navigation lists it. Text
code remains a document item; the asset route is for object-backed files.

Run public endpoints through `publication.resolve`. Unlisted and invite
tokens are bearer secrets, not email login. Do not leak them in referrers or
expose author or account metadata. Token label is only a fallback for a guest
comment's blank name. Comment parents must share target, release and item.
Trust `x-meridian-client-ip` for rate limiting only outside dev, where locked
ingress overwrites it with Cloudflare's address so a reader can't spoof it.

Treat frozen Markdown as untrusted: the asset route redirects (`302`, `private, no-store`,
`Referrer-Policy: no-referrer`) to a signed object-store URL and does not sanitize Markdown
rendered elsewhere. The reader uses the shared Markdown parser so escaped URL text doesn't turn
back into a link.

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

Roleplay reads only its pinned snapshot, even after republish; the runner checks
that a turn can fit before charging, and has no Chat, Work, drafts or tools that
change canon (billing in [billing](../../billing/.context/CONTEXT.md)). See the
[turn lifecycle](state-machines.md).

## Video bundle

Export only the published snapshot; the bundle does not republish. Its
manifest names actual ZIP paths, not live tree addresses, so reserve its name
during archive naming and read binaries from snapshot-owned keys.
