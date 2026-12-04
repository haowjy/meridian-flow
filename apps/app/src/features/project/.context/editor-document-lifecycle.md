# Editor document lifecycle

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [host lifetime](../context/DocumentHost.tsx)
- [admission and binding](../context/ContextDocumentHost.tsx)
- [presentation scope](../context/document-presentation.ts)
- [typed addresses](../../../lib/context-route.ts)

Address admission and content startup have different owners. An accepted
address says **which document**, not whether local persistence or first sync
is ready. Opening in main commits one address; the host follows it instead of
receiving a parallel selection. Read-only viewers skip live-room admission.
Uploads have no Editor address and open in a dialog; see
[pane placement](pane-state-machine.md).

## Native history

Claim an application navigation before retiring older decisions. The
TanStack history patch owns native traversal and restores the accepted entry
before writing departure state: don't normalize it a second time in the
router. The shared Work guard can retire a Save/Discard/Keep editing dialog
without clearing its draft. A cancelled open publishes nothing. Simultaneous
ID lookups may share work but must keep independent caller lifetimes.

## What stays visible

For a same-project, same-Work Editor handoff, keep the prior usable page
interactive without a spinner. Phone retention keeps its path, breadcrumb
and editor together; its navigation can supersede the pending open. Don't
show prior content as the requested page for a different project, Work
recovery or a blocked destination. Cold entry keeps pane geometry, then
uses a delayed skeleton. Key the fallback, not the editor; settlement
removes it immediately.

## Review addresses

A review item binds by document id in its owner's draft replay, not by the
Live path. A drafted deletion can read Live; a draft-created document cannot
settle at a plain path. If a bound identity withdraws from Live into a draft,
follow the withdrawal recorded in the replay, not a command response or the
sidebar Work. Attached Space and Personal Space documents follow the same
rules when the Work stages changes on their lists. Scratch and account Agents
stay Live. See [draft review](../../draft-review/.context/draft-review.md).
