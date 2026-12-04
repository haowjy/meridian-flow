# features/debug — Dev observability

## Start here

- [overlay controls](../DebugOverlay.tsx)
- [trace surface](../trace/TraceViewer.tsx)
- [server feed](../trace/server-feed.ts)
- [call grouping](../llm-calls/derive-llm-calls.ts)

The debug pill is an entry point: inspect each kind of state through the surface
that already owns it, and add a signal to the pill only when no inspector owns it.

## Contracts

- **Read-only.** The pill and inline inspector read public hooks, stores and
  owner-gated debug endpoints.
- **Build-stripped.** `DEBUG_FEATURE_ALLOWED` is true only for
  `import.meta.env.DEV` or a build with `VITE_DEBUG_OVERLAY=1`. The route-level gate
  has to stay statically eliminable by Vite, or debug code ships.

See [overlay-interaction.md](overlay-interaction.md),
[trace-viewer.md](trace-viewer.md) and [llm-calls.md](llm-calls.md).
