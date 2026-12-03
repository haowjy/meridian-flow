# Summarizer

One `ConversationSummarizer` port (`ports/conversation-summarizer.ts`, implemented in
`summary/conversation-summarizer.ts`) serves both paid summaries: compaction C and
handoff seed S. The path rule is [branch or rolling once][kb-summarizer]; there is no
caller-selected path.

## Owner and source

The owner supplies the billed account and the turn that receives the response rows;
the source is the thread and optional cutoff being summarized. Compaction owns C and uses
its thread; handoff owns S and uses the cutoff owner's thread. Both project through
`projectActiveHistoryWithBakes`, so the summary reads the same frozen history as the
runtime.

Branch requests preserve the source request's fields (output limit, tools, tool
choice, reasoning, cache key, cache retention) and add only the summary instruction, so the
cached prefix doesn't change. The keep-open instruction embeds the read schema
unless the advertised `read` input schema matches the current one. Older bakes can
carry another schema; the rolling path never advertises tools. The warm branch's retained-scope rule exempts
`## Documents to keep open`, so documents shown only in the retained tail can be
listed; the rolling path sees only the cut, and the server's recent-document defaults
cover the tail there.

If a summary returns non-empty text alongside stray `tool_use` blocks, the text is kept, the
tool calls are discarded, and a `summary.stray_tool_use_ignored` warning is emitted. If the
warm branch fails with calls-only `tool_use`, `request_too_large` (`context_overflow`), or
`max_tokens`, the summarizer keeps its billed `SummaryResponse` row in `modelResponses`,
emits `summary.branch_fallback_to_rolling`, and falls back once to the rolling path.
`credits_exhausted`, `provider_error`, and rolling failures fail the summary cleanly.
The rolling path targets `hardFitLimitTokens` (using the injected
`compactionPolicyFor` output-reserve ceiling) when sizing segments and splits
oversized single blocks across segments rather than refusing locally on an
estimate; if a provider still rejects a segment with `context_overflow`, the
summary fails with `request_too_large`.

Before either path, one settled-authority revision query over the source projection
supplies changed document URIs.

## Paid rows and settlement

Every branch or rolling segment takes its own credit hold through the
[model-call service](state-machines.md#model-call-hold). The service settles the
debit before the summarizer handles a provider rejection or starts another
segment. Spent credits reject the summary as `credits_exhausted` without a
response row. A segment that returns normally keeps its priced row even when the
gateway reports an error or a later segment fails. If the stream throws, the
hold still settles with any usage seen, but that segment has no response row.
`settleSummaryResponses` stores the rows, not the debits.

[kb-summarizer]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/compaction.md#two-summary-paths
