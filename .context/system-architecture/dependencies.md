# Dependencies

The map shows exchanges; this page states the checked import boundaries.

## The rules

- Apps import packages, never the reverse.
- [Domain imports](../CONTEXT.md) use public indexes without cycles. Test
  support is outside that check. Only the files Biome lists may deep-import
  `threads/ports/turn-graph.js`.
- Domain code must not value-import composition in `lib/`.
- The runtime must not gain ties to document, billing or Work code. Remove
  a row with the import; never add one.

## Package-to-app imports

| from | to | rule | example file |
|---|---|---|---|

## The runtime's ties to document, billing and Work code

Rule: **the runtime does not import document, billing or Work code.**

The agent runtime (`domains/runtime`) is to be cut free of the document, billing and Work code so another
product can use it. Until that lands it must not grow new ties, so this rule is checked per importing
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
| `loop/prompt/available-skills.ts` | `file-policy` |
| `loop/prompt/available-skills.ts` | `packages` |
| `loop/compaction/compaction-revisions.ts` | `context` |
| `loop/compaction/compaction-successor.ts` | `@meridian/agent-edit` |
| `loop/compaction/important-files.ts` | `@meridian/agent-edit` |
| `loop/prompt/context-builder.ts` | `notices` |
| `loop/delivery/delivery-service.ts` | `notices` |
| `loop/delivery/runtime-delivery.ts` | `notices` |
| `loop/execution/execute-loop.ts` | `@meridian/agent-edit` |
| `loop/lifecycle/frontier-recording.ts` | `@meridian/agent-edit` |
| `loop/prompt/inbox-context.ts` | `notices` |
| `loop/lifecycle/orchestrator.ts` | `context` |
| `loop/lifecycle/orchestrator.ts` | `packages` |
| `loop/permissions/agent-chain.ts` | `file-policy` |
| `loop/permissions/agent-chain.ts` | `packages` |
| `loop/prompt/reference-context.ts` | `@meridian/agent-edit` |
| `loop/lifecycle/run-state.ts` | `@meridian/contracts/works` |
| `loop/prompt/skill-files.ts` | `file-policy` |
| `loop/prompt/skill-files.ts` | `packages` |
| `loop/controls/thread-controls.ts` | `@meridian/contracts/works` |
| `loop/execution/tool-dispatch.ts` | `@meridian/agent-edit` |
| `loop/prompt/turn-context-assembly.ts` | `packages` |
| `loop/prompt/work-context.ts` | `@meridian/contracts/works` |
| `loop/prompt/work-context.ts` | `projects` |
| `loop/controls/write-mode-switch.ts` | `@meridian/contracts/works` |
| `loop/controls/write-mode-switch.ts` | `projects` |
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

`tools/document-text.ts` and `tools/invalid-arguments.ts` move with `tools/core-tools.ts` when the runtime is split out.
