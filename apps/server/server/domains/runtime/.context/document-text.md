# Document text in history

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [labelled tool output](../tools/document-text.ts)
- [observation frontiers](../loop/lifecycle/frontier-recording.ts)
- [reference context](../loop/prompt/reference-context.ts)
- [replay evidence](../loop/compaction/compaction-revisions.ts)

## Stored labels and replay

The v1 result fields still say `hash` even when they hold paragraph numbers.
Use the saved renderer and labels (missing renderer means legacy hashline),
not the current room's text. Ordinary replay uses stored parts. Compaction
elides stale copies only where it already breaks the prefix; `thread_history`
stubs every copy without rewriting stored history or inputs.

## Revision evidence

A null revision is unverifiable, not permission to read current content.
It is not interchangeable with shown-link evidence. Wrap-up results that
held a call did not execute a command: preserve the not-run result, don't
pair it with an edit or treat it as stale output.

## Shown links

Keep evidence host-only. An edit hands it to Collab in its command transaction;
a read does so once its block is stored; writer references do so with their
blocks. A fork reads eligible source shows through its cutoff without
copying rows. Handoffs and children inherit none.

## Observation frontiers

The `tree` room stores shown names, not document text. Record the exact paths
rendered; key their meaning by list and folder, not mount spelling.

Only blocks present in a request can contribute observation evidence.
An observation row may outlive its block after a crash, so look up by
eligible block IDs, not just room. Edit evidence commits with the command;
reads and visible refusal text attach after the result block. Work that
returned nothing before timeout attaches nothing.

Freeze paragraph labels per model response. A later sibling read or edit
can change the labels for the next response, never the identity of the
current selector. Grep only seeds an empty snapshot. The seen map has a
different baseline per paragraph, advancing only when it is printed in
full. If a historical frontier no longer checks out, use the saved bodies
by ID for planning while keeping the original selector IDs. See the
[label machine](state-machines.md#document-label-snapshot).

## Tool policy and elision

Register the text treatment per tool; don't guess when pairing or policy is
missing. Replace the whole projected content, including media, with the
stub. Only a completed compaction applies frozen elisions; forks inherit
them through the owning turn. Elide every retained copy of a fully
[re-shown file](compaction.md#important-files), including one still current;
keep the stale stub when a block also contains a different stale document.
Preserve writer prose and mentions in pinned messages. Check revisions
at the actual write destination, not always Live.
