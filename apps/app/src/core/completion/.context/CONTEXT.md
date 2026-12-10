# Completion contracts

## Browser projection

Other Works appear as `authority` rows pointing at their scratch root, so one open enters their
files; the host (not the browser) retains cold Work trees via `port.retain` when the typed text
addresses them, so keep cold-source containers reachable while loading. Every container gets a
unique `writerPath` by construction: Space folders keep their bare name, and colliding built-in
areas or Works take a distinguishing spelling (Work handle, `~` for Personal, or `areaMarker` for
Unfiled) shown as their menu label so every row round-trips through the text. Typed paths match
against containers only (without traversing files or unrelated sources), case-insensitively and
longest prefix first after stripping an optional leading `@` and `/`, with `~/` resolved directly
against Personal ("Your files") before matching Space folders. Complete writer paths through
`onCompleteSegment` as literal text so internal `.meridian/` paths never appear in writer prose;
terminal selection still inserts the canonical `AuthoritativeReference`. The reference browser
admits notes under `.context/` and the `.meridian/unfiled` root, but omits comments and their
folders. Do not use the files sidebar's dot-entry filter here.

## Menu lifecycle

A host may keep an open menu session with zero rows while loading or showing an
empty state. Same-session refreshes preserve the active row by `rowId`, not
index, so loading updates don't jump the highlight. Release the
`SuggestionHostLease` once on close—covering both ordinary key handling and
dismissal—so keys don't stay captured.
