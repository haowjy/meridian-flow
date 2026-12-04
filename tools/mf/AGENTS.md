# tools/mf

Terms: [Flow glossary](../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [commands](src/main.ts)
- [account session](src/core/session.ts)
- [room probe](src/core/loro-socket.ts)
- [checkout port discovery](../dev/lib/dev-ports.ts)

Agent-facing dev CLI for this worktree's app API, not application runtime code.
Read [`.context/CONTEXT.md`](.context/CONTEXT.md) first. Document commands read
Flow paths and print the canonical plain path, e.g. `manuscript/Chapter 1`, `kb/Kael`<!-- context-ref: ignore -->
or `~/spaces/me/notes`.

- `./mf` drives the shared client core ([`@meridian/thread-client`](../../packages/thread-client/AGENTS.md)),
  so its debugging is faithful. `thread view` prints the view model and never words or
  decides a row. Where a feature has no shared core yet, `./mf` calls the server API and
  its claims say so. Missing data needs a server route behind the debug
  gate, not a CLI-side database query or business logic.
- No CLI retry loop: the shared transport retries only the failed thread, and
  observers wait through retryable errors until the command deadline.
- Pass a contracts JSON decoder on HTTP reads that feed a success claim; never assert an
  unknown body into success.
- Workspace imports: `@meridian/contracts` and `@meridian/thread-client`, and for `doc` the
  tree-list and document-room clients (`project-tree`, `agent-edit`, `markup`,
  `prosemirror-schema`, `document-model`, `loro-prosemirror`): a tree change has no route, so `./mf` writes the list as the browser
  does. From
  [`tools/dev`](../dev), only [`lib/dev-ports.ts`](../dev/lib/dev-ports.ts) and [`lib/dev-stack.ts`](../dev/lib/dev-stack.ts), so `./mf` finds the stack
  from the record `pnpm dev` writes.
- Keep `src/core/` domain-free. Command groups can import another group's helpers, never
  [`main.ts`](src/main.ts).
- Set `process.exitCode`, never call `process.exit()`, which can truncate piped output.
