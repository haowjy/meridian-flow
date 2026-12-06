# tools/dev

## Start here

- [checkout stack entry](dev.ts)
- [process lifetime](dev-supervisor.ts)
- [stack discovery](lib/dev-stack.ts)
- [checkout ports](lib/dev-ports.ts)
- [database selection](lib/dev-db.ts)

Local tooling, not an application dependency. See [dev contracts](.context/CONTEXT.md).

- One port source: `DEV_PORT_BASE` in the checkout's `.env.local`. Code that
  talks to a stack uses `runningStack` or `requireRunningStack`; only launch
  or port-avoidance code uses `resolveDevPorts`. Don't silently pick new ports.
- Derive database URLs through `applyDevEnvToProcess`; administer through
  `lib/dev-db.ts`. Never guess a mangled URL or fall back to shared data.
  Tests use owned databases with rollback or FK-ordered reset, not per-case
  truncation. Change dev schema with `pnpm db:generate` then `pnpm db:reset`.
- The dev Postgres container is shared between checkouts. Test Compose
  changes under another project name and port. Within a major, only
  `pnpm dev:infra:upgrade` from merged main may replace the shared image.
  Keep the 16-to-19 port rewrite until the main checkout uses 54423 and no
  clients rely on the old container; then retire both together.
- Only the supervisor publishes a stack. Never reset Tailscale routes or
  signal by process name, pattern or port. Use the stack record and verify
  PID start time. Don't stop a stack you didn't start. Store no secrets in
  the record.
- Keep checkout, stack, port and tailnet helpers free of import-time side
  effects.
- Code that runs app or server modules runs on Bun, the runtime production
  ships: start scripts with `bun`, and a package CLI that runs them with
  `bun --bun` (Vite, Nitro, Vitest). Without `--bun`, a CLI's `node` shebang
  wins and it runs on Node, which is fine for tools that don't run product
  code (`pnpm`, `tsc`, Nx, Lingui, drizzle-kit, Playwright). A child process
  of our code starts with `process.execPath`.
- Keep one route ownership inventory in the app launcher. Dev proxies
  preserve the original Host for sign-in.

## The supervisor

`pnpm dev:stacks` shows memory and idle time. The last `[dev]` log line
explains a stop. A restart rereads env files but keeps initial shell
overrides such as `MODEL_PROVIDER=mock`. Linux idle tracking uses
`/proc` CPU time; `ps` loses too much precision there.

Changing Nitro's watch scope? Run `pnpm test:probes dev-watcher` on an owned dev stack to catch rebuilds after sibling pnpm hardlinks.

## Cleaning up

End the processes you started (including Nx and browser sessions), then
`wt remove <branch>` from another checkout. The post-remove hook collects
unclaimed databases. If the checkout was removed another way, run
`pnpm dev:gc-dbs -- --yes`.
