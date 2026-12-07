# LLM Calls

## Start here

- [call lanes](../llm-calls/derive-llm-calls.ts)
- [call view](../llm-calls/LlmCallsViewer.tsx)
- [durable evidence feed](../trace/server-feed.ts)

Lifecycle polling stays independent from prompt capture: model-request content
never enters lifecycle events, the trace store, `EventSink` or JSONL logs.

The contracts package owns the Markdown projection and prefix summary used by both
this UI and `./mf thread context`. Keep presentation logic there when the UI and CLI
need the same answer.
