# History tools and lineage scope

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [visible history](../spawn/thread-history.ts)
- [windowing and numbering](../spawn/history-window.ts)
- [lineage listing](../spawn/thread-ls.ts)
- [summaries](../tools/history-summaries.ts)
- [read scope](../spawn/resolve-readable-thread.ts)

History, read-only report access, and `spawn.from` share one read-scope check;
sending messages has separate authority.

A direct handoff connects its destination and the owner of the cutoff in both directions;
it grants no access to earlier handoffs or the other side's lineage.

## History projection and navigation

- **Continuous numbering across compactions:** compaction summaries are numbered entries in the same sequence as conversation turns, so a reader can jump to or expand a compaction directly and turn numbers stay stable across the whole chat.
- **Run-starting inputs split AI replies:** writer messages, agent messages, child completions, and sourced system notifications each get an ordinal; consecutive assistant turns between them merge into one AI entry so a multi-step tool loop reads as one reply. Purely informational system turns (write-mode switches, Work context, notices) never split replies, never get ordinals, and never appear on pages; each attaches as a hidden item to the entry immediately before it (or to entry 1 if it precedes any entry) so an item's `N.K` handle never shifts as later turns arrive, counted in the hidden-items line as injected messages and inspectable via expansion.
- **Whole messages, shrinking windows:** pages show messages whole (only capping a single giant message at the expansion ceiling) and fit the page budget by dropping entries farthest from the focus rather than slicing prose into fragments. Navigation hints always point at the first dropped entry, and in-progress entries appear only when contiguous with the shown settled ones.
- **No refusals on combinations or ranges:** parameter precedence resolves combinations without error, and out-of-range ordinals (including on expansion) clamp to the last entry with a header note so a guessing caller never hits a dead end.
- **Whole-conversation tool listing:** filtering by tool names without an explicit range scans the full conversation paged by call count, because an empty default tail window makes earlier edits look absent.
- **Projected-only search:** search matches only text that appears in the corresponding page projection, so elided document references and write payloads never leak into snippets or trigger false positives. Each hit names where it matched (turn vs item) and gives the matching open call (`around` for a message entry, `expand` for an item).
- **Branch-switch anchoring:** when a handed-off chat reads its cutoff owner and the owner has switched branches before the cutoff, history anchors on the cutoff turn so ordinals quoted in the seed remain valid.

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
