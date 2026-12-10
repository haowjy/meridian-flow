# Completion contracts

## Browser projection

Loaded Works appear as `authority` rows pointing at their scratch root, so one open enters their
files; only Works whose scratch tree is already loaded in the session are offered. Every container
gets a unique `writerPath` by construction: Space folders keep their bare name, and colliding
built-in areas or Works take a distinguishing spelling (Work handle or `areaMarker` for Unfiled)
shown as their menu label so a row round-trips through the text. Known exceptions, left as rare
names: a Work named with `/` or named `~` can route to a Space path, and a folder name containing
` @` closes the menu (the matcher reads a new trigger). Typed paths match against
containers only (without traversing files or unrelated subtrees), segment-by-segment after
stripping an optional leading `@` and `/`: exact case wins, falling back to case-insensitive only
when unambiguous. `containerReference` is published only when the typed path names a linkable
container with no search remainder. Complete writer paths through `onCompleteSegment` as literal
text so internal `.meridian/` paths never appear in writer prose; terminal selection still inserts
the canonical `AuthoritativeReference`. The reference browser admits notes under `.context/` and
the `.meridian/unfiled` root, omits comments and their folders, and does not offer Personal or
account-settings (`home`) sources. Do not use the files sidebar's dot-entry filter here.

## Menu lifecycle

A host may keep an open menu session with zero rows while loading or showing an
empty state. Same-session refreshes preserve the active row by `rowId`, not
index, so loading updates don't jump the highlight. Release the
`SuggestionHostLease` once on close—covering both ordinary key handling and
dismissal—so keys don't stay captured.
