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
  truncation. Change dev schema with `pnpm db:generate --name <slug>` then
  `pnpm db:migrate` (`pnpm db:reset` only when re-running an edited branch migration).
- The dev Postgres container is shared between checkouts. Test Compose
  changes under another project name and port. Within a major, only
  `pnpm dev:infra:upgrade` from merged main may replace the shared image.
  Keep the 16-to-19 port rewrite until the main checkout uses 54423 and no
  clients rely on the old container; then retire both together.
- Only the supervisor publishes a stack. Never reset Tailscale routes or
  signal by process name, pattern or port. Use the stack record and verify
  PID start time. Don't stop a stack you didn't start. Store no secrets in
  the record.
- Keep `dev-supervisor.ts`, `dev-stacks.ts`, and `lib/{app-ssr-bundles,checkout,dev-env,dev-ports,dev-stack,dev-tailscale}.ts`
  free of import-time side effects and non-Node runtime dependencies, with
  explicit `.ts` extensions and `import type` on relative imports: the supervisor
  and `dev:stacks` run directly on Node's built-in TypeScript (no `tsx`), and
  `lib/app-ssr-bundles.ts` also runs standalone against a built `.output` dir.
  Other scripts under `tools/dev/` run via `node --import tsx`.
- `pnpm smoke:prod-boot` builds both apps, imports every reachable SSR/page
  chunk under `apps/app/.output/server` in a child Node process (`--ssr-bundles-only [dir]`
  runs that check alone), checks `/`, `/login`, and `/healthz` (the server boots on a fresh
  database migrated by the release step, as on Fly), and checks
  `apps/server/.output/server` for chunk import cycles.
- Keep one route ownership inventory in the app launcher. Dev proxies
  preserve the original Host for sign-in.

## The supervisor

The supervisor spawns `nitro` and `vite` directly from each app's
`node_modules/.bin/` (not through `pnpm --filter`) so no wrapper processes stay
alive. `pnpm dev --server-only` runs only `server` (`clientBuild: "none"`) and
skips app readiness checks and app port reservation. `pnpm dev:stacks` shows
memory and idle time. The last `[dev]` log line explains a stop. A restart
rereads env files but keeps initial shell overrides such as
`MODEL_PROVIDER=mock`. Linux idle tracking uses `/proc` CPU time; `ps` loses too
much precision there.

Changing Nitro's watch scope? Run `pnpm test:probes dev-watcher` on an owned dev stack to catch rebuilds after sibling pnpm hardlinks.

## Cleaning up

End the processes you started (including browser sessions), then
`wt remove <branch>` from another checkout. The post-remove hook collects
unclaimed databases. If the checkout was removed another way, run
`pnpm dev:gc-dbs -- --yes`.
