# History tools and lineage scope

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [visible history](../spawn/thread-history.ts)
- [lineage listing](../spawn/thread-ls.ts)
- [summaries](../tools/history-summaries.ts)
- [read scope](../spawn/resolve-readable-thread.ts)

Use `resolveReadableThread` for history, read-only report access and
`spawn.from`; sending messages has separate authority.

A direct handoff connects its destination and the owner of the cutoff in both directions;
it grants no access to earlier handoffs or the other side's lineage.

`expand` numbers name the same conversation turns across ordering, paging and compaction;
previews of running work don't enter that cursor chain.

Expanded edit quotes are dated evidence, not current document reads; compaction drops them but keeps history results with no quoted edits.

Model report reads follow the latest finished run; writer spawn cards each pin their own execution.

## The model never reads a failure

Keep model-facing tool returns (including failures) and retained output.
Do not print a turn's diagnostics to the model, including in `expand` or
summary input. A cancelled marker is a writer action, not a failure reason.
An unfinished tool says it did not finish. Child failure can reach its
parent through typed spawn/report returns, not through reconstructed chat
error lines.

## Guidance follows held access

A seed's history hint reflects held access at its boundary. Compaction uses
[the access it recorded](compaction.md#projection); a later tool notice
doesn't rewrite frozen history.
