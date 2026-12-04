# Dependencies

The map shows exchanges; this page states the checked import boundaries.

## The rules

- Apps import packages, never the reverse.
- [Domain imports](../CONTEXT.md) use public indexes without cycles. Test
  support is outside that check. Only the files Biome lists may deep-import
  [the turn graph](../../apps/server/server/domains/threads/ports/turn-graph.ts).
- Domain code must not value-import composition in [the server's lib directory](../../apps/server/server/lib).
- The runtime must not gain ties to document, billing or Work code. Remove
  a row with the import; never add one.

## Package-to-app imports

No package imports an app today.

| from | to | rule | example file |
|---|---|---|---|

## The runtime's ties to document, billing and Work code

Rule: **the runtime does not import document, billing or Work code.**

The agent runtime is to be cut free of document, billing and Work code so another product can use it. Until that lands it must not grow new ties, so this rule is checked per importing
file and counts type-only imports (the runtime can't be lifted out while it needs those types to
compile). Files are under `apps/server/server/domains/runtime/`; a domain is named by its last segment. Test files and test support (`*.test.*`, `__tests__`, `tests`, `fixtures`, `test-support`) don't count.
The modules are the packages `@meridian/agent-edit` and `@meridian/markup`, the subpath
`@meridian/contracts/works`, and the server domains `context`, `tree`, `projects`, `file-policy`,
`packages`, `notices`, `billing` and `storage`. The rows record ties already in main. Never add
a row; delete it with its import.

| file | imports |
|---|---|
| `admission/user-turn-admission.ts` | `@meridian/markup` |
| `admission/user-turn-admission.ts` | `context` |
| `index.ts` | `projects` |
| `loop/available-skills.ts` | `file-policy` |
| `loop/available-skills.ts` | `packages` |
| `loop/compaction-revisions.ts` | `context` |
| `loop/compaction-successor.ts` | `@meridian/agent-edit` |
| `loop/compaction/important-files.ts` | `@meridian/agent-edit` |
| `loop/context-builder.ts` | `notices` |
| `loop/delivery/delivery-service.ts` | `notices` |
| `loop/delivery/runtime-delivery.ts` | `notices` |
| `loop/execute-loop.ts` | `@meridian/agent-edit` |
| `loop/frontier-recording.ts` | `@meridian/agent-edit` |
| `loop/inbox-context.ts` | `notices` |
| `loop/orchestrator.ts` | `context` |
| `loop/orchestrator.ts` | `packages` |
| `loop/permissions/agent-chain.ts` | `file-policy` |
| `loop/permissions/agent-chain.ts` | `packages` |
| `loop/reference-context.ts` | `@meridian/agent-edit` |
| `loop/run-state.ts` | `@meridian/contracts/works` |
| `loop/skill-files.ts` | `file-policy` |
| `loop/skill-files.ts` | `packages` |
| `loop/thread-controls.ts` | `@meridian/contracts/works` |
| `loop/tool-dispatch.ts` | `@meridian/agent-edit` |
| `loop/turn-context-assembly.ts` | `packages` |
| `loop/work-context.ts` | `@meridian/contracts/works` |
| `loop/work-context.ts` | `projects` |
| `loop/write-mode-switch.ts` | `@meridian/contracts/works` |
| `loop/write-mode-switch.ts` | `projects` |
| `spawn/child-run-coordinator.ts` | `packages` |
| `spawn/resolve-child-invocation.ts` | `packages` |
| `spawn/resolve-readable-thread.ts` | `context` |
| `spawn/thread-history.ts` | `context` |
| `spawn/thread-ls.ts` | `context` |
| `tools/agent-thread-context.ts` | `packages` |
| `tools/core-tools.ts` | `@meridian/agent-edit` |
| `tools/core-tools.ts` | `@meridian/contracts/works` |
| `tools/document-text.ts` | `@meridian/agent-edit` |
| `tools/grep-result.ts` | `@meridian/agent-edit` |
| `tools/grep-result.ts` | `context` |
| `tools/history-summaries.ts` | `@meridian/agent-edit` |
| `tools/inspection-tools.ts` | `context` |
| `tools/invalid-arguments.ts` | `@meridian/agent-edit` |
| `tools/skill-tool.ts` | `@meridian/agent-edit` |

[Document text](../../apps/server/server/domains/runtime/tools/document-text.ts) and
[invalid arguments](../../apps/server/server/domains/runtime/tools/invalid-arguments.ts) use the
command vocabulary in agent-edit. Move them with the
[document tool definitions](../../apps/server/server/domains/runtime/tools/core-tools.ts) when the runtime is split out.
