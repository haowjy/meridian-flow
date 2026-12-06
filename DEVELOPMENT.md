# Development guide (v3)

Setup and day-to-day workflow for the TypeScript monorepo.

See also [AGENTS.md](AGENTS.md) and the PR body's `## Changelog` section.

## Environment

Secrets and provider keys live in **`.env` on the main git checkout** (copy from [`.env.example`](.env.example)). Linked worktrees do not get their own `.env`, and no repo value is exported into your shell. Every dev entry point (`pnpm dev`, `pnpm bootstrap`, `db:*`, `pnpm test:db`, Playwright, the smoke scripts) loads its own env at startup through `applyDevEnvToProcess` ([`tools/dev/lib/dev-env.ts`](tools/dev/lib/dev-env.ts)): the checkout's own `.env.local` (gitignored, per-checkout overrides) first, then the main checkout's `.env`, each filling only variables the shell has not set. A variable the shell sets wins even when its value is empty, and so does a key in `.env.local`: `LIVE_TEST_MODEL=` in either turns off a main-`.env` setting. This holds for `pnpm dev` too: the stack gets your shell's environment (minus `INIT_CWD` and `npm_*`, which pnpm sets for the command itself), so `COMPACTION_SUMMARIZER_MODEL=foo pnpm dev` reaches the server. `pnpm dev:restart` restarts the services with the environment the stack started with and reads the `.env` files again, so `MODEL_PROVIDER=mock pnpm dev` then `pnpm dev:restart` stays on the mock. To change or drop a shell variable, `pnpm dev --stop`, then start again with the environment you want. `pnpm dev` is the supported way to run the stack: a bare `nitro dev` gets no repo env, and a bare `vite dev` in `apps/app` reads only its own checkout's `.env*` files (Vite `loadEnv`), so a linked worktree gets none of the main `.env`.

Set `DATABASE_URL` only in the main `.env`: the main checkout uses that database and each linked worktree gets `<name>_<worktree directory name>` on the same server (`:54423`), whatever branch is checked out in it. Setting it in `.env.local`, or leaving another checkout's URL in your shell, is an error.

For `psql`, run `tools/dev/psql [psql args…]`. It targets this checkout's database through `PG*` variables set for `psql` alone, so nothing stays in your shell or shows in `ps`.

### Toolchain

Node and Python are pinned in [`.tool-versions`](.tool-versions): Node 26.13.1 and Python 3.12, which resolves to the newest installed 3.12.x. Everything runs on Node — Vite, Nitro, Vitest, production, and the TypeScript scripts under `tools/` and `./mf` (via `node --import tsx`; the dev supervisor and `pnpm dev:stacks` run on Node's built-in TypeScript). A full move to Bun was measured in December 2026 (#1340) and dropped: tests ran about 2 s faster, and Bun differed from Node in worker termination, memory limits and the Nitro dev server. `mise activate` in your shell rc resolves the pins.

```bash
mise install                  # download the pinned versions
eval "$(mise activate bash)"  # add to ~/.bashrc so every shell gets the pinned Node and Python
```

`mise current` prints the versions a shell resolves (`node 26.13.1`, `python 3.12.x`).

Runtime dev-tool contracts: [tools/dev/.context/CONTEXT.md](tools/dev/.context/CONTEXT.md).

### Stripe test-mode workflow

Local dev can run with no Stripe keys. In that mode the billing gateway is
`null`: checkout, portal, and Stripe webhooks are unavailable, but the free tier
and model-call consumption still work against the local credit ledger.

To exercise checkout or webhooks, set Stripe test-mode values in the main
checkout's `.env`: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the
`STRIPE_PRICE_PLAN_*` entries used by the billing catalog. Run the Stripe CLI to
forward test webhooks to the server URL from `pnpm dev:urls`, then use Stripe test
cards / test subscriptions.

## First-time setup (main checkout)

Clone with a blob filter, so screenshots, the lockfile and migration snapshots
download only when something reads them:

```bash
git clone --filter=blob:limit=200k <repo-url>
```

That fetches about 100 MB, source history included, instead of the whole history
(about 370 MB). The current tree's large files download on checkout, and an old
image downloads on first read.

Then, in the checkout:

```bash
mise install                  # pinned Node and Python from .tool-versions
eval "$(mise activate bash)"  # or add this line to ~/.bashrc
pnpm install
cp .env.example .env          # DEV_AUTH_BYPASS=1 needs no WorkOS keys; fill them in for real login
pnpm dev                      # starts Postgres, creates this checkout's database, installs the baseline, starts the stack
pnpm dev:urls
```

## Linked worktree

Feature work runs in a separate directory, not the main checkout. Create one:

```bash
git worktree add ../meridian-flow.worktrees/<slug> -b h/<branch>
cd ../meridian-flow.worktrees/<slug>
pnpm install
pnpm dev                                        # creates and sets up the worktree's own database on first run
```

| Concern | Behavior |
|---------|----------|
| `.env` | Read from the main checkout (no copy into the worktree); `.env.local` here overrides it, except `DATABASE_URL` |
| `DATABASE_URL` | Derived as `meridian_<worktree directory name>` from the main `.env` (main checkout keeps `meridian`); a different one in your shell throws |
| Postgres | One Docker container on `:54423`; each worktree gets its own database |
| Ports | Each checkout's own block, kept as `DEV_PORT_BASE` in its `.env.local` (chosen the first time `pnpm dev` or `pnpm dev:urls` runs in a worktree); `pnpm dev:urls` prints them |
| `pnpm dev:infra` | Shared — starts Postgres if it is not running and healthy, as the container already is; never recreates it. `pnpm dev` does this itself |
| `pnpm dev:infra:upgrade` | Shared — recreates the container onto the image tag in your checkout's compose file. Run it from a checkout that has merged `main`; an older branch's compose file would flip the server back to the image it knows |
| Git hooks | Tracked in [`.githooks/pre-commit`](.githooks/pre-commit); `pnpm install` installs a shim that runs it |
| Commits | Run `git` from the worktree directory you edited in |
| Typecheck cache | Per-worktree incremental `.tsbuildinfo` files under `node_modules/.cache/tsc/`. `TSC_NO_CACHE=1 pnpm typecheck` forces a fresh run |

**First browser load after `pnpm install`** in a fresh worktree can hit a
stale-Vite-deps crash: Vite's pre-bundled dependency cache may hold a
duplicate React copy, causing `useContext` to return `null` in layout
components (e.g. `AuthenticatedLayout`). A hard reload (Ctrl+Shift+R) clears
the stale bundle and resolves it. This is a Vite dep-optimization artifact,
not an app bug.

## Local database

Postgres comes from a Docker container built from `tools/postgres/Dockerfile`: `postgres:19.0` plus `pg_bigm` (btree_gin and pg_trgm are contrib), with `pg_bigm` preloaded. Writer search needs all three. Compose is `tools/dev/docker-compose.yml`. App schema is Drizzle in `packages/database`. Auth is WorkOS AuthKit with app-owned `public.users`. Local dev can skip it: `DEV_AUTH_BYPASS=1` makes every request the dev user (`DEV_AUTH_USER_ID`, default `test`, email `<id>@example.com`), refused outside `NODE_ENV=development`. Set it to `0` to test real login.

| Command | Purpose |
|---------|---------|
| `pnpm dev:infra` | Start the Postgres Docker container (`:54423`) if it is not running and healthy. It is never recreated, so any branch's `pnpm dev` or `bootstrap` is safe |
| `pnpm dev:infra:upgrade` | Build the image and recreate the container onto the tag in `docker-compose.yml`; the data volume stays. The one command that moves the shared server to a new image (e.g. after merging `main` that bumps the pg_bigm tag) |
| `pnpm db:check-extensions` | Prove pg_bigm is preloaded and the search extensions install and serve a 1-character Han `LIKE` (rolled back) |
| `pnpm db:migrate` | Apply Drizzle migrations |
| `pnpm db:generate` | Regenerate the baseline from schema and SQL inputs |
| `pnpm db:studio` | Drizzle Kit Studio |
| `tools/dev/psql [args…]` | Run `psql` against this checkout's database |
| `pnpm bootstrap` | What `pnpm dev` does before it starts the stack, on its own: start Postgres if it is down, create the checkout's database, install the baseline |
| `pnpm dev:gc-dbs -- --yes` | Drop stale worktree and stopped managed-test databases; preserve live worktrees, any database with a connection, active tests, reserved manual-test names, and reserved databases |

**One-time move to Postgres 19 (a new container, `meridian-dev-postgres19-1`, on `:54423`; this note and the `:54422` rewrite go once every checkout has merged).** After merging `main`, a running stack still points at the old database: run `pnpm dev --stop && pnpm dev`. That starts the new container and creates your database from the baseline; a `.env` that still says `:54422` is pointed at `:54423` for you. Dev data is disposable, but to carry yours over, with both containers up: `pg_dump "postgresql://postgres:postgres@127.0.0.1:54422/<db>" | psql "postgresql://postgres:postgres@127.0.0.1:54423/<db>"` (after `pnpm dev` has created `<db>` on 54423, drop and recreate it empty first). The old `meridian-dev-postgres-1` keeps running for checkouts that haven't merged; the removal steps are in [tools/dev/AGENTS.md](tools/dev/AGENTS.md).

### Resetting a dev database

Until launch, resetting a database is always an option. `pnpm db:reset`, run
from the checkout that owns the database, destroys its schema and data, then
installs the baseline from `0000_baseline` and the included SQL functions.
Back up anything you need first. `pnpm db:migrate` cannot upgrade a database
whose migration history predates `0000_baseline`; reset it instead. Never reset
someone else's database or a shared deployment.

Against local Postgres, `pnpm test:db` creates and migrates a uniquely named
template owned by that invocation and clones eight isolated worker databases
from it. Set `DB_TEST_WORKERS=1..8` to lower concurrency on a busy server. After
Vitest exits, an ownership-validated detached child drops the workers and
template without making the test command wait for PostgreSQL checkpoints.
Cleanup logs live in `.meridian/db-test-cleanup/<owner-pid>.log`.
`pnpm dev:gc-dbs -- --yes` recognizes managed names and can reclaim leftovers
(or in-flight cleanup) only after the owning test process has stopped. Manually named test
databases that must survive GC use `<base>_test-manual-<label>`; test lifecycle
prefixes are reserved from worktree directory names.

## Worktree cleanup

Remove a finished worktree from another checkout:

```bash
wt remove <branch>
```

worktrunk refuses a dirty or unmerged worktree and deletes the merged branch. The
checkout's dev stack stops itself within 15 seconds of the checkout disappearing,
however it was removed. The repository's `post-remove` hook
([`.config/wt.toml`](.config/wt.toml)) then runs `pnpm dev:gc-dbs -- --yes`, which
drops every database whose worktree no longer exists. worktrunk asks once per
machine to approve that hook; `--yes` answers it for an agent.

After removing a worktree any other way (`git worktree remove`, deleting the
folder), run `pnpm dev:gc-dbs -- --yes` yourself.

Details: [tools/dev/.context/CONTEXT.md](tools/dev/.context/CONTEXT.md), [packages/database/README.md](packages/database/README.md).

## Git hooks

`pnpm install` runs `prepare` → [`.githooks/install.sh`](.githooks/install.sh), which puts a `pre-commit` shim in the hooks directory all worktrees share. The shim runs the checked-out branch's own [`.githooks/pre-commit`](.githooks/pre-commit), so the main checkout and every linked worktree run their own version. If you set `core.hooksPath` yourself, git skips the shim: call `.githooks/pre-commit` from your hook.

| Hook | Runs |
|------|------|
| **pre-commit** | Staged Biome, `pnpm typecheck:staged`, then `node tools/ci/check-context.mjs --remind` |

`typecheck:staged` skips documentation-only changes. Otherwise, `tools/ci/workspace-graph.mjs` selects projects
and dependent consumers from staged paths, including both ends of a rename and
deleted paths. A path no project owns (root configuration, the lockfile, patches,
`tools/release/`) selects every project.
Selection reads the Git index; each project's `tsc` check reads the working
tree, including unstaged edits. It does not validate a staged snapshot or stash
files. `pnpm typecheck`, `pnpm check` and CI retain full-project checks.
See [selection and cache inputs](tools/ci/README.md#staged-typechecking).

Verify: `.githooks/pre-commit`. Do **not** use `git commit --no-verify` unless explicitly approved.

## Commits and step-by-step history

Branch history should replay verified work: **one plan phase or logical step → one commit**, with hooks green before the next step.

1. Finish one phase or logical step.
2. Stage **only** files for that step.
3. `git commit` with a message that states what and why.
4. Add the matching `Added:`, `Changed:`, `Fixed:` or `Removed:` line to the PR body's `## Changelog` section.
5. Start the next phase.

Prefer separate commits per package or layer when it helps review (e.g. `packages/database`, then `tools/dev`). Fold small review fixes into that phase's commit or an immediate follow-up.

`git log --oneline` on the branch should read like the plan: phase → verified commit → next phase.

## Checks (manual)

Full gates, beyond the staged selection used at commit time:

```bash
pnpm lint           # all static checks (pnpm lint:biome for Biome only)
pnpm typecheck
pnpm test
pnpm check          # static/unit gates + DB suites when local Postgres is reachable
pnpm test:db        # force the managed Postgres-backed suite
pnpm test:all       # unit + managed DB suites in one Vitest run (requires Postgres)
```

## Dev server

Each checkout's stack runs on its own `localhost` ports
([`tools/dev/lib/dev-ports.ts`](tools/dev/lib/dev-ports.ts)). The main checkout uses
20000 (app), 20001 (server) and 20002 (www). A linked worktree gets a block of its
own between 20010 and 27999: the first command there that needs the ports (`pnpm dev`,
`pnpm dev:urls`) picks one from a hash of the worktree's path, skips blocks this
repository's other checkouts already hold, and writes it to the worktree's `.env.local`
as `DEV_PORT_BASE=<port>`. That line is the only place a checkout's ports come from;
`DEV_PORT_BASE` in the shell is ignored. If another program holds a port, `pnpm dev`
fails naming it: change the number in `.env.local`. The same line in the main
checkout's `.env.local` moves the main stack off 20000.

```bash
pnpm dev                    # start the app and server; prints the URLs when both answer
pnpm dev --server-only      # start only the API server (no Vite app), for ./mf, API work and backend probes
pnpm dev --www              # also run the marketing site
pnpm dev --tailscale        # also publish the stack on your tailnet (see below)
pnpm dev:production-client  # serve the built client instead of Vite's dev client
pnpm dev:urls               # this checkout's URLs, and whether the stack is up
pnpm dev:restart            # restart the services in place, same environment
pnpm dev --stop             # stop this checkout's stack
pnpm dev:stacks             # every checkout's running stack, its memory and idle time
```

`pnpm dev` needs no setup step before it. It starts the Postgres container if it is
down, creates this checkout's database if it is missing and installs the baseline if
the database has none. It stops only when a different baseline is installed, because
replacing one erases the database: run `pnpm db:reset`.

A flag adds to a running stack. `pnpm dev --www`, `--tailscale` or
`pnpm dev:production-client` against a stack that lacks it (including a
`--server-only` stack) stops the stack and starts it again with that added, in
the environment of the shell you typed it in. A plain `pnpm dev` never changes
a running stack; it prints what is up. To take something away (or drop down to
`--server-only`), `pnpm dev --stop` and start again. `--server-only` cannot be
combined with `--production-client`, `--www`, or `--tailscale`.

`pnpm dev` starts one background supervisor (`tools/dev/dev-supervisor.ts`) that
runs the services and writes their output to `logs/dev.log`. It records itself in
`.meridian/dev-stack.json`, which is how `--stop`, `./mf` and `pnpm dev:stacks`
find the stack. The supervisor stops the whole stack when a service exits, when
the checkout is removed, or after `DEV_IDLE_STOP_MINUTES` (default 60, `0` turns
it off) without work.

The browser talks only to the app URL: Vite proxies the server's HTTP and
WebSocket paths to the server's port.

### Opening a stack from another device

The services listen on `127.0.0.1` only. `pnpm dev --tailscale` also publishes the
stack on your tailnet with `tailscale serve`, on the same port numbers:
`https://<machine>.<tailnet>.ts.net:<app port>`, and the www port with `--www`. The
URLs are printed with the others. The routes last as long as the stack: any stop
removes them, an idle stop included. A port that Tailscale already serves for something
else is never replaced; the start fails and names it. The dev sign-in bypass accepts a
tailnet host, so anyone on the tailnet then acts as the dev user.

Without Tailscale, forward the app port over SSH:
`ssh -L <port>:localhost:<port> <host>`.

### After a reboot

Postgres must be running before `pnpm dev`. The container restarts with Docker
(`restart: unless-stopped`); if it is missing, run `pnpm dev:infra`.

## Workstation: wrapped ripgrep

On the maintainer's workstation, `rg` is a memory-capped wrapper; run
`~/.local/bin/rg.real` to bypass it.

## Vite crashes with ENOSPC (file watchers)

With several dev worktrees plus an editor running, the kernel inotify watch
budget can run out; Vite then dies mid-HMR with
`ENOSPC: System limit for number of file watchers reached` and the stack
stops. On Linux, raise the limit and start it again:

```bash
sudo sysctl fs.inotify.max_user_watches=1048576
# persist: echo fs.inotify.max_user_watches=1048576 | sudo tee /etc/sysctl.d/60-inotify.conf
pnpm dev
```

Editors are the biggest consumers (a long-running Cursor/VS Code can hold
200k+ watches) — restarting the editor also frees budget.
