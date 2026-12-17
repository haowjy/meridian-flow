# First deploy contract

This folder documents the first deployment shape for Meridian Flow's v3 stack:
`@meridian/app`, `@meridian/server`, and `@meridian/www`.

## Route ownership

One ingress ([`apps/app/Caddyfile`](../../apps/app/Caddyfile), running inside the app machine) gives the app and API one
public origin.

| Public route | Owner |
|---|---|
| `/api/auth/callback` | app (it owns the WorkOS callback; `apps/app/src/server/api-route-ownership.ts` lists app-owned paths) |
| `/api/*` (the rest), `/ws/*`, `/mcp`, `/.well-known/oauth-protected-resource*` | server |
| everything else, including `/healthz` | app |

Browser clients use same-origin relative HTTP/WS paths. In dev the app's port proxies the server-owned paths, so the
browser sees one origin there too. The landing site is static on its own Cloudflare Pages hostname and
does not go through ingress. Standing up an environment: [the runbook](./runbook.md).

## Build and start commands

```bash
pnpm --filter @meridian/app build
pnpm --filter @meridian/server build
pnpm --filter @meridian/www build
```

A production build needs `MERIDIAN_RELEASE` (any id; the deploy uses the 12-character commit) when there is no
git checkout to take one from, as in the images. The app and server have Dockerfiles at `apps/<name>/Dockerfile`, built
with the repository root as context and `--build-arg MERIDIAN_RELEASE=<id>`; the server image also carries
`/app/migrate.mjs`, the pre-deploy command.

### Static landing site

TanStack Start prerenders the HTML, including the Pages `404.html` fallback. Publish only
`apps/www/dist/client`, not the server bundle that Vite uses to prerender. Set `MERIDIAN_APP_ORIGIN`
when building for staging. The smoke check reads the build’s `MERIDIAN_RELEASE` from a meta tag in the landing
HTML; Wrangler’s upload commit label does not identify the files served by the custom domain. A production
build defaults to `https://studio.meridian-flow.com` and goes to a separate Pages project on
`www.meridian-flow.com`, deployed via the manual `production` dispatch in
[`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml).

### Native dependency: sharp

The server converts HEIC and TIFF images to WebP previews with `sharp`, which ships a
native `.node` binding and libvips as per-platform packages (`@img/sharp-<os>-<arch>`,
`@img/sharp-libvips-<os>-<arch>`). Run `pnpm install` and the server build on the target OS,
libc (glibc or musl) and architecture, or build in an image that matches it. Never copy
`node_modules` or `apps/server/.output` across platforms: the traced
`.output/server/node_modules` holds only the builder's platform packages.

The previews are made in a child process (`image-preview-worker.ts`, which the build emits
as `.output/server/workers/image-preview-worker.mjs`), bounded by a parent-side
resident-memory watchdog. A child that dies leaves its file with a file card, not a failed save.

## Database

Staging and production use Postgres. Dev uses a Docker container built from `tools/postgres/Dockerfile`
(`postgres:19.0` plus pg_bigm) for
Postgres only; the app schema remains Drizzle-owned in `@meridian/database`.
Auth is WorkOS AuthKit with `public.users` as the identity table.

Local checkouts apply pending migrations against their own dev database with:

```bash
pnpm --filter @meridian/database db:migrate
```

Staging and production deploys apply migrations automatically via `node /app/migrate.mjs`
in the server image's pre-deploy/release command (never run the local command against a
deployed database).

### Production Postgres needs the pg_bigm image

The database baseline (`0000_baseline.sql`) creates `pg_bigm`, `btree_gin`, and `pg_trgm`
(for planned writer project search, [#1173](https://github.com/haowjy/meridian-flow/issues/1173);
document `grep` currently reads stored block text and Loro rooms and matches in RE2 worker
threads, with no `pg_bigm` index in the schema yet). Stock `postgres:19.0` and Fly Managed
Postgres lack `pg_bigm`. Before installing any release, use an image built from
`tools/postgres/Dockerfile` and confirm the extensions below are available.

1. **Back up first.** Take a WAL-G base backup or Fly volume snapshot you can restore from.
2. **Build and deploy the image.** Deploy `tools/postgres` with `fly deploy tools/postgres -c "$PWD/fly/<env>/db.toml" --ha=false` from the repository root (see the [runbook](./runbook.md#7-first-deploy-order)).
3. **Change only the image.** Stay on Postgres 19 and keep the existing `pg_data` volume. A major
   version change or a new, empty volume means a dump and restore instead.
4. **Keep the preload.** The image starts Postgres with `shared_preload_libraries=pg_bigm` on
   its command line, so a data volume with an older `postgresql.conf` still loads it. Do not
   override CMD or entrypoint in `fly/<env>/db.toml`.
5. **Check it.** `select name, default_version from pg_available_extensions where name in
   ('pg_bigm', 'btree_gin', 'pg_trgm')` returns all three, and `show shared_preload_libraries`
   includes `pg_bigm`.

Dev and CI already run pg_bigm: both build the same Dockerfile (`pnpm dev:infra:upgrade` moves
an existing dev container onto a new tag within a major).
`pnpm db:check-extensions` checks that `pg_bigm` is preloaded and that a `gin_bigm_ops` index
serves a 1-character Han `LIKE` query.

Migrations are an ordered chain starting at `0000_baseline.sql`, listed in
`packages/database/src/migrations/meta/_journal.json`. Pre-deploy (`node /app/migrate.mjs`)
verifies that the database's installed ledger matches a prefix of the image's chain and
applies any pending migrations in one transaction under a session advisory lock. A history
mismatch always stops the deploy; deployments never wipe or repair a database automatically.

<<<<<<< HEAD
Until the first deploy that retains data (Fly staging's first live deploy),
`src/migrations/baseline.sha256` is absent and `0000_baseline.sql` is still regenerated in
place. If a baseline change reaches staging before the freeze, pre-deploy stops with a
history mismatch on `0000_baseline`, and an operator resets staging explicitly (discarding
all pre-freeze staging rows; [runbook](./runbook.md#3-secrets-per-fly-app)).

To switch to permanent append-only migrations at Fly staging's first live deploy:
1. Merge the final pre-freeze baseline to `main` and reset staging's pre-freeze DB once.
2. Run `pnpm db:freeze`, commit `src/migrations/baseline.sha256` and the removal of
   `src/functions/` and `src/schema/sql/`, and merge that commit to `main`.
3. Deploy the resulting server image to staging (which builds and tags it with `baseline.sha256`
   present); that exact digest can then be promoted straight to production.

When `APP_ENV=production`, pre-deploy refuses to migrate until `baseline.sha256` exists and
matches `0000_baseline.sql` and `meta/0000_snapshot.json`. From that commit on, every
migration merged to `main` is immutable (checked against `origin/main` by `pnpm check`), so
staging keeps its data across merges. See [database guidance](../../packages/database/AGENTS.md).
=======
The baseline is frozen (`packages/database/src/migrations/baseline.sha256`). When
`APP_ENV=production`, pre-deploy refuses to migrate unless `baseline.sha256` exists and
matches `0000_baseline.sql` and `meta/0000_snapshot.json`. Every migration merged to `main`
is immutable (checked against `origin/main` by `pnpm check`), so staging and production keep
their data across deploys. See [database guidance](../../packages/database/AGENTS.md).
>>>>>>> origin/main

## Environment variables

Production env vars are platform-provided through secrets/env management. There
is no committed production `.env`.

Required baseline:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection |
| `WORKOS_API_KEY` | WorkOS API key |
| `WORKOS_CLIENT_ID` | AuthKit client id |
| `WORKOS_COOKIE_PASSWORD` | Sealed session cookie encryption (≥32 chars) |
| `WORKOS_REDIRECT_URI` | AuthKit callback URL registered in WorkOS |
| `SECRETS_SEALING_KEY` | Seals every stored secret: writers' MCP connection tokens, own provider API keys (via a derived subkey), and Flow MCP bearer signing. 32 random bytes, base64 (`openssl rand -base64 32`). Keep a copy outside Fly and R2: losing or rotating it makes every writer re-enter API keys and reconnect MCP |
| `MERIDIAN_APP_ORIGIN` or `WORKOS_REDIRECT_URI` | The server accepts billing return URLs only on `MERIDIAN_APP_ORIGIN` or on the origin of `WORKOS_REDIRECT_URI`; with neither set, checkout and the billing portal are refused |
| `MERIDIAN_API_ORIGIN` | Server origin used by Caddy and app SSR when the app and server are not same-process (`.flycast` on Fly.io so stopped staging servers wake on demand) |
| `APP_ENV` | Set to `production` for production deploys and `staging` for staging; with `NODE_ENV=production` and `APP_ENV` unset, the server counts as production |

Provider-conditioned model variables:

| Variable | When needed |
|---|---|
| `FLOW_ANTHROPIC_API_KEY` | Anthropic model provider |
| `FLOW_OPENAI_API_KEY` | OpenAI model provider |
| `FLOW_DEEPSEEK_API_KEY` | DeepSeek provider (Anthropic-compatible endpoint); no model routes to it today |
| `FLOW_DEEPINFRA_API_KEY` | DeepInfra provider; serves `deepseek-flash`, the default and summarizer model, so production refuses to start without it |
| `FLOW_GEMINI_API_KEY` | Google Gemini provider |

`FLOW_GITHUB_TOKEN` is needed in staging and production. Every new account imports the writing
pack from GitHub, and Agent package Import, Update and the Update-available check use the same
GitHub API. Without a token the server shares GitHub's 60 requests an hour per address: a burst
of signups can use it up, and those accounts get the pack only when the server retries an hour
later. A token with no scopes (public repositories only) is enough; it is sent only to
`api.github.com`.

`LIVE_TEST_MODEL=<registry model id>` sends every model call to that model. Production
refuses it and staging allows it. Startup fails if it is set in production, names an unknown
model, or names a model whose provider has no key. Leave it unset in production.

### Stripe webhook

For each paid subscription tier, create a recurring Stripe Price and set the
environment variable named by its row in
[`billing-config.json`](../../apps/server/server/domains/billing/domain/billing-config.json).
Free does not use Stripe. The config sets the credit grant; Stripe Price metadata
is not needed. To change a grant, add a new Price with its own row and variable.
Deploy the binding before exposing the Price through Checkout or the customer
portal. Retire old rows with `offered: false` and keep their variables pointing to
the same Prices permanently, so delayed invoice deliveries still settle.

Register `/api/billing/webhooks/stripe` on the public app origin as a Stripe
snapshot endpoint with API version `2026-11-18.endive`. Use test mode in
staging. Set the endpoint signing secret as `STRIPE_WEBHOOK_SECRET` on the
server and enable the [billing event list](../../apps/server/server/domains/billing/.context/CONTEXT.md#stripe-webhooks).

Before going live, use staging to make a test-mode purchase, refund it and check that the
credit balance drops. Cancel a test subscription and check its monthly credit
is no longer available. Confirm successful delivery through the public endpoint
in Stripe.

### Object-store variables on the app service too

The app service sets the page's `Content-Security-Policy: img-src …` header. It lists the
origin the object store's signed read URLs point at, which it works out from the same
variables as the server (`packages/contracts/src/object-store-env.ts`): `OBJECT_STORE_PROVIDER`
or `MERIDIAN_BACKENDS`, `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION` and
`S3_FORCE_PATH_STYLE`. Give the app service the same values as the server's. When they differ,
the browser blocks every uploaded picture, figure and preview, and nothing fails at boot.
With `S3_FORCE_PATH_STYLE` off the policy also allows `<bucket>.` subdomains of the endpoint.

No external package-execution provider is part of the Meridian Flow v3 deployment contract.
