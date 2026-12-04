# History tools and lineage scope

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [visible history](../spawn/thread-history.ts)
- [lineage listing](../spawn/thread-ls.ts)
- [summaries](../tools/history-summaries.ts)
- [read scope](../spawn/resolve-readable-thread.ts)

Use `resolveReadableThread` for history, read-only report access and
`spawn.from`; sending messages has separate authority. See
[thread tools](../../../../../../docs/api/thread-tools.md).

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
