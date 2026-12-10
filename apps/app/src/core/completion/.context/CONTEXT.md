# Completion contracts

## Browser projection

Other Works appear as `authority` rows pointing at their scratch root, so one open enters their
files; the host (not the browser) retains their trees, so keep cold-source containers reachable
while loading. Typed paths match container `writerPath` prefixes directly, case-insensitively
(longest prefix first, after stripping an optional leading `@` and `/`, with `~/` accepted as an
input alias for Personal and Space folders winning ties against built-in areas of the same name),
rather than through `resolveHref`, which rewrites `~/x` to `~/spaces/me/x` and would break
Personal (`~/`) browsing. Complete writer paths through `onCompleteSegment` so internal
`.meridian/` paths never appear in writer prose; terminal selection still inserts the canonical
`AuthoritativeReference`. The reference browser admits notes under `.context/` and the
`.meridian/unfiled` root, but omits comments and their folders. Do not use the files sidebar's
dot-entry filter here.

## Menu lifecycle

A host may keep an open menu session with zero rows while loading or showing an
empty state. Same-session refreshes preserve the active row by `rowId`, not
index, so loading updates don't jump the highlight. Release the
`SuggestionHostLease` once on close—covering both ordinary key handling and
dismissal—so keys don't stay captured.
