# Completion contracts

## Browser projection

Other Works appear as drillable `authority` rows until opened; the host (not
the browser) retains their trees, so keep cold-source containers reachable
while loading. Complete URI segments through `onCompleteSegment` rather than
display labels so canonical addresses survive renames. The reference browser
admits notes under `.context/` but omits comments and their folders. Do not use
the files sidebar's dot-entry filter here.

## Menu lifecycle

A host may keep an open menu session with zero rows while loading or showing an
empty state. Same-session refreshes preserve the active row by `rowId`, not
index, so loading updates don't jump the highlight. Release the
`SuggestionHostLease` once on close—covering both ordinary key handling and
retreat (backtrack/dismiss)—so keys don't stay captured.
