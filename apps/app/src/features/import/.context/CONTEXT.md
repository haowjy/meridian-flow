# Import contracts

## Start here

- [client import lifetime](../import-coordinator.ts)
- [visible progress](../import-presentation.ts)
- [Continue checks](../match-continue.ts)
- [tree placement](../pending-roots.ts)
- [upload state](../upload-attempt.ts)

See [AGENTS.md](../AGENTS.md) for upload and reveal ownership. Loose files and
routed exports don't have pending folder roots.

## Continue and hash reports

Match a re-pick against fresh detail by root name, kind and path; size and
modified time only break ties. Changed awaiting files upload as picked now.
Received files are never sent again; hash only the differing or already-marked
ones. “Edited after upload” compares disk to the receipt. The receive-time
“changed after pick” fact clears only when the original pick equals the receipt.
Either, both, or neither can hold.

Reports are owed by the record, not by the attempt. The server accepts hashes
only while uploading, so the last send and Import without them both wait for the
report. Retry preserves that obligation unless the server refuses it with a 4xx
(the marks are advisory). A bounded local read that can't finish leaves the
entry missing or its mark unchanged.

## Presentation

A finish that beats Stop hides Stop before any optional detail read. A failed
organize keeps the atomic reveal contract: Try again or Stop, never partial
import. Clean results can acknowledge immediately; skips that matter to the
writer need a look. Acknowledgements apply across tabs.

Remember observed root identities across navigation. The bridge expires from
learning creation, not from the last mount. Reserve the real folder's slot so
reveal doesn't jump. A historical creation receipt alone never makes a root live.

[Runtime recipe](../../../../../../docs/qa/README.md#import).
