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

`thread_history` numbers conversation entries continuously (`1..N`) across compactions,
rendering compactions as inline markers rather than page barriers. Each run-starting
input gets its own ordinal: writer requests, injected user-role messages (such as steers
or agent messages), and run-starting system notifications (`subagent_update` child
completions and sourced `system_update` notifications from `messageTurnFor` /
`intent: "message"`). Purely informational system turns (such as `work_context`,
`write_mode_switch`, and `notices`) do not split AI entries and stay hidden unless
`include: ["system_messages"]`. All consecutive assistant turns between two boundaries
merge into one AI entry with one ordinal. On a default page, user and system-notification
entries show whole while an AI entry shows only the last message block across its merged
assistant turns (even if tool calls follow it), ending with one short line naming hidden
items when anything is omitted (e.g. `(2 earlier messages, 2 tool calls: expand: 2)`);
only an AI entry with no message at all shows a `Tools: …` line with short call summaries
(tool + target from `shortenCallArgs`, never document bodies). `expand: N` lists all
items across the merged turns in order with continuous `N.K` numbers, `expand: "N.K"`
opens one item in full, and `include: ["tools"]` / `["tool_results"]` adds tool calls and
earlier messages inline (`include: ["thinking"]` adds thinking). Messages on a page print
whole (never cut to preview budgets); `thread_history` fits `PAGE_TOKENS` by dropping
entries farthest from the window anchor (`tail`/`before`: drop oldest; `from`: drop
newest; `around`: drop farthest neighbors first) and updates `Earlier:`/`Later:` to
reflect the entries actually shown. At least the focus entry is always shown; only if a
single message exceeds `EXPAND_TOKENS` is it cut with its `expand: "N.K"` hint. Inline
compaction summaries cap at 600 tokens with a `from: N` hint unless the window opens at
that compaction's opening ordinal (`from: N`), which renders the summary in full. Parameter combinations never refuse (`expand` > `query` > `tools` > `around` >
`from`/`before` > tail), and out-of-range ordinals clamp to the last page. Passing
`tools: ["read", ...]` (or `["*"]`) renders a compact list of only matching tool calls
within the chosen window (`user_only` ignored) with real `N.K` numbers, short targets
(never document bodies), and error/summary notes; combining `query` with `tools` searches
only those tools' calls. In-progress entries keep their ordinal in the `In progress:`
section.

When a handed-off chat reads its cutoff owner and the owner has switched branches before
the cutoff, `thread_history` anchors the read at `originTurnId` so seed ordinals stay valid.

`query` stays aligned with page projection: default search matches writer messages and
final assistant messages, and `include: ["tools"]` / `["tool_results"]` also searches
in-between assistant messages and tool calls. It uses a two-stage search (SQL `strpos`
candidate pre-filter followed by projection matching on `describeBlock` output) so elided
`@`-reference bodies and `write`/`edit` document payloads never produce false positives or
leak into snippets. When the candidate batch cap stops a scan before the range finishes,
the result states the last scanned turn and gives a `from: K+1` continuation call rather
than reporting a final count.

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
