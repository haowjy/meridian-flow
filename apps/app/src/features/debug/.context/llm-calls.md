# LLM Calls

## Start here

- [call lanes](../llm-calls/derive-llm-calls.ts)
- [call view](../llm-calls/LlmCallsViewer.tsx)
- [durable evidence feed](../trace/server-feed.ts)

The pop-out joins metadata-only gateway lifecycle events with an explicit read of the
canonical request sent to the model. Lifecycle polling stays independent from prompt
capture: model-request content never enters lifecycle events, the trace store,
`EventSink` or JSONL logs.

Prompt content loads only when the user opens a call with both `threadId` and
`turnId`. The endpoint returns the selected request and its immediate predecessor so
the inspector can compare adjacent tool-loop prefixes.

The contracts package owns the Markdown projection and prefix summary used by both
this UI and `./mf thread context`. Keep presentation logic there when the UI and CLI
need the same answer.
