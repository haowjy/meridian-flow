# Dependencies

The map's pictures show what moves between parts. This page holds what they leave out: the rules
about who may import whom, and where the code breaks them today.

## The rules

The domain rules are also written down in [root CONTEXT](../CONTEXT.md), and `pnpm check:domains` enforces them. Everything else, including
ordinary imports between apps, packages and features, is not listed anywhere.

- **Apps import packages; no package imports an app.** Nothing breaks it today.
- **Server domains are acyclic, and a domain reaches another only through its public `index.ts`.** Threads reference project and Work ownership, never the reverse. `tree` (the project tree's list store and readers) sits below `file-policy`, `collab` and `context`. `pnpm check:domains` fails on a value-import cycle between domains and on a deep import into another domain; test files and test support are outside it, and so is `threads/ports/turn-graph.js` (only that path), which `biome.json` restricts to a listed set of files.
- **Domains do not value-import `lib/`.** (Type imports are allowed.) `lib/` is the composition root: it may import every domain and wire them together.
- **The app's layers (`routes`, features, `client`, `components`, `core`, `lib`) have no written rule**, and imports run both ways between them, so a feature importing another feature is not a break.
- **The agent runtime (`domains/runtime`) does not import document, billing or Work code.** Its ties are listed [below](#the-runtimes-ties-to-document-billing-and-work-code).

A new domain import of `lib/`, a cycle edge or a deep import is a regression: remove the import. Prefer deleting a runtime row below to adding one.

## Package-to-app imports

No package imports an app today.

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
`packages`, `notices`, `billing` and `storage`. The rows record ties already in main; remove a
row with its import rather than growing the list.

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
| `loop/execute-loop.ts` | `@meridian/contracts/works` |
| `loop/frontier-recording.ts` | `@meridian/agent-edit` |
| `loop/inbox-context.ts` | `notices` |
| `loop/orchestrator.ts` | `context` |
| `loop/orchestrator.ts` | `packages` |
| `loop/permissions/agent-chain.ts` | `file-policy` |
| `loop/permissions/agent-chain.ts` | `packages` |
| `loop/preview-thread-swap.ts` | `billing` |
| `loop/preview-thread-swap.ts` | `packages` |
| `loop/reference-context.ts` | `@meridian/agent-edit` |
| `loop/run-state.ts` | `@meridian/contracts/works` |
| `loop/skill-files.ts` | `file-policy` |
| `loop/skill-files.ts` | `packages` |
| `loop/thread-controls.ts` | `@meridian/contracts/works` |
| `loop/thread-setup.ts` | `packages` |
| `loop/tool-dispatch.ts` | `@meridian/agent-edit` |
| `loop/tool-dispatch.ts` | `@meridian/contracts/works` |
| `loop/turn-context-assembly.ts` | `@meridian/contracts/works` |
| `loop/turn-context-assembly.ts` | `packages` |
| `loop/work-context.ts` | `@meridian/contracts/works` |
| `loop/work-context.ts` | `projects` |
| `loop/write-mode-switch.ts` | `@meridian/contracts/works` |
| `loop/write-mode-switch.ts` | `projects` |
| `model-call.ts` | `billing` |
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
| `tools/types.ts` | `@meridian/contracts/works` |
| `tools/web-tools.ts` | `billing` |
