# History tools and lineage scope

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [visible history](../spawn/thread-history.ts)
- [windowing and numbering](../spawn/history-window.ts)
- [lineage listing](../spawn/thread-ls.ts)
- [summaries](../tools/history-summaries.ts)
- [read scope](../spawn/resolve-readable-thread.ts)
- [Space chat search](../spawn/thread-search.ts)

History, `thread_search`, read-only report access, and `spawn.from` share one read
scope: any chat the writer can see in the caller's Space while they are a member, the chat
feed's visibility rule, resolved by `findReadableByRef` ([why][kb-reading]). Sending messages has separate authority. A handoff's destination
reads its cutoff owner only up to the cutoff.

`thread_search` is the writer's chat search (`searchProjectChats`), not a second matcher.
`thread_history`'s `query` uses the same normalization: a text block matches in SQL on
`search_text` and in the rendered entry through `searchTextMatches`/`searchSnippet`, so the
two steps can't disagree. Other block types (tool calls, cards) only prefilter, and the
rendered-entry match decides.

[kb-reading]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/conversations.md#reading-another-conversations-history

## History projection and navigation

- **Continuous numbering across compactions:** compaction summaries are numbered entries in the same sequence as conversation turns, so a reader can jump to or expand a compaction directly and turn numbers stay stable across the whole chat.
- **Run-starting inputs split AI replies:** writer messages, agent messages, child completions, and sourced system notifications each get an ordinal; consecutive assistant turns between them merge into one AI entry so a multi-step tool loop reads as one reply. Purely informational system turns (write-target dividers, Work context, notices) are omitted from `thread_history` completely: the model already gets the current write target and Work in its live prompt, so past switches add noise, not understanding.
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
