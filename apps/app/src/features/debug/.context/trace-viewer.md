# Streams

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [stream surface](../trace/TraceViewer.tsx)
- [producers](../trace/install-trace-capture.ts)
- [trace store](../trace/use-trace-store.ts)
- [server subscription](../trace/server-feed.ts)

`DebugPopout` portals into a child window that shares the opener's JavaScript context.
Capture therefore stays in the main page, and closing the window doesn't stop it.
Browser operations have to use the child document, so focus, clipboard activation and
downloads stay in that window.

## Trace store

`subscribeToTraceStore` coalesces render notifications per JavaScript turn, while
`subscribeToTraceEvents` publishes every append synchronously for `waitForEvent`.
Captured events are never coalesced, reentrant appends queue in order, and listener
failures can't escape into the observed transport.

`window.__meridianTrace` returns structured clones so automation can't mutate retained
records.

Pausing freezes the current projection while capture and ring eviction continue.
Filters and exports use that projection or the live one, never a second store.

## Producers

Register wire taps before any subtree can create a socket. The runtime debug
toggle controls the viewer, not capture, and Fast Refresh must preserve observer
sequences through `import.meta.hot.data` ([transport context](../../../core/transport/.context/CONTEXT.md)).

Trace records are allowlisted metadata—never content, nested catch-up events,
socket URLs, close-reason text, Join auth, versions or update bytes.

