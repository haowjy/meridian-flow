# Summarizer

## Start here

- [summary calls](../summary/conversation-summarizer.ts)
- [summary input](../summary/transcript.ts)
- [summary path](../summary/summary-path.ts)

Compaction and handoff share one summarizer and the same active history
projection as runtime. The owner supplies the payer and response turn;
the source is the conversation and cutoff, which can belong to another chat.

A warm branch preserves the cached request prefix. Its instruction includes
the read schema unless the advertised schema matches; an older bake may not.
Allow keep-open suggestions from the retained tail even though the summary
omits it. Rolling context sees only the cut, so server defaults cover the tail.

Fall back once to rolling after a warm calls-only or context/size failure;
do not retry a payment or provider error as another path. Preserve usable
text alongside stray calls, but never execute them. Size rolling segments by
the budget; split oversize blocks instead of refusing on an estimate.

Each call settles usage independently before the next segment. Keep priced
response rows even if a later segment or publication fails. A thrown
stream can report usage without leaving a response row. Seed/compaction
settlement stores rows, not debits. See the
[summary policy](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/compaction.md#two-summary-paths).
