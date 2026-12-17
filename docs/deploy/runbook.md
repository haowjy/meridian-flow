# Stand up staging and production on Fly.io and Cloudflare

For the owner, once per environment. Staging comes first and validates the full Fly.io shape;
production waits until staging passes every acceptance check below. Afterwards, pushes to `main`
deploy changed services to staging automatically, and production promotes staging's exact image
digests by manual dispatch ([`deploy.yml`](../../.github/workflows/deploy.yml)).

```text
browser ─▶ Cloudflare (SSL Full strict, adds X-Meridian-Origin-Auth; Access on staging)
             └─▶ meridian-flow-ingress[-staging] (Caddy, only public app)
                   ├─▶ meridian-flow-app[-staging].internal:3000     /, /api/auth/callback
                   └─▶ meridian-flow-server[-staging].internal:4000  /api/*, /ws/*, /mcp, /.well-known/oauth-protected-resource*
                         └─▶ meridian-flow-db[-staging].internal:5432  (Postgres 19 + pg_bigm + WAL-G → R2 backups bucket)
browser ─▶ Cloudflare Pages (www)
browser, model providers ─▶ R2 uploads bucket (signed links the server issues)
```

Only `meridian-flow-ingress[-staging]` gets public IP addresses. `app`, `server`, and `db` have
no public IPs and are reachable only over Fly's 6PN private network (`.internal`). App configs
live in [`fly/staging/`](../../fly/staging/) and [`fly/production/`](../../fly/production/).

Substitute `<env>` (`staging` or `production`), `<suffix>` (`-staging` for staging, empty for
production), `<host>` (e.g. `staging.meridian-flow.com` or `studio.meridian-flow.com`), and
`<www host>` (e.g. `www-staging.meridian-flow.com` or `www.meridian-flow.com`).

## 1. Fly.io apps, volume, IPs, and certificate

All apps live in Fly org `personal`, region `iad`.

```bash
for svc in db server app ingress; do
  fly apps create "meridian-flow-${svc}<suffix>" --org personal
done
```

### Database volume

Create one 10 GB volume in `iad` with daily snapshots retained for 5 days (Fly keeps the first
10 GB of snapshots free; auto-extend is configured in `fly/<env>/db.toml`):

```bash
fly volumes create pg_data \
  --app "meridian-flow-db<suffix>" \
  --region iad \
  --size 10 \
  --snapshot-retention 5 \
  --yes
```

### Public IPs and TLS certificate (ingress only)

Allocate a shared IPv4 (free) and a dedicated IPv6 (free) on `ingress` only, then register the
custom hostname:

```bash
fly ips allocate-v4 --shared --app "meridian-flow-ingress<suffix>"
fly ips allocate-v6 --app "meridian-flow-ingress<suffix>"
fly certs add "<host>" --app "meridian-flow-ingress<suffix>"
fly certs setup "<host>" --app "meridian-flow-ingress<suffix>"
```

Note the IPv4, IPv6, and every validation record `fly certs setup` prints (the
`_fly-ownership.<host>` TXT, and an `_acme-challenge.<host>` CNAME if it lists one) for step 4
(Cloudflare DNS). Verify that `db`, `server`, and `app` have **no** public IPs:

```bash
for svc in db server app; do
  fly ips list --app "meridian-flow-${svc}<suffix>"
done
```

Each must print no allocated addresses.

## 2. R2 buckets and Healthchecks.io

Create two separate R2 buckets per environment so a leaked upload credential cannot read database
backups and a staging key cannot touch production:

1. **Uploads bucket** (`meridian-flow-<env>`):
   ```bash
   cf r2 buckets create --name "meridian-flow-<env>" --location-hint enam
   ```
   - Create an R2 API token scoped to **this bucket only** with **Object Read & Write**.
     Record its S3 access key (token ID) and S3 secret key (SHA-256 hex of the token value).
   - Add a bucket CORS rule allowing `PUT`, `GET`, and `HEAD` from `https://<host>` with header
     `Content-Type`, exposing `ETag`, max age `3600`. Without it, browser uploads fail with an
     unreadable error because R2 omits CORS headers on refusals.
   - Add a lifecycle rule deleting objects under `incoming/` after 2 days (unsealed uploads).
   - Verify before pointing the server at it:
     ```bash
     S3_ENDPOINT="https://<account-id>.r2.cloudflarestorage.com" \
     S3_BUCKET="meridian-flow-<env>" S3_REGION=auto \
     S3_ACCESS_KEY="<key>" S3_SECRET_KEY="<secret>" \
     PROBE_ORIGIN="https://<host>" \
     pnpm test:probes direct-put
     ```

2. **Backups bucket** (`meridian-flow-backups-<env>`):
   ```bash
   cf r2 buckets create --name "meridian-flow-backups-<env>" --location-hint enam
   ```
   - Create a **separate** R2 API token scoped to this backups bucket only with **Object Read &
     Write**. Never reuse the uploads token.

3. **Healthchecks.io checks** (3 checks per environment, free tier holds up to 20):
   - `meridian-flow-<env>-wal-archive`: period 5 min, grace 15 min (`HEALTHCHECK_ARCHIVE_URL`)
   - `meridian-flow-<env>-base-backup`: period 24 h, grace 2 h (`HEALTHCHECK_BACKUP_URL`)
   - `meridian-flow-<env>-restore-drill`: period 7 d, grace 6 h (`HEALTHCHECK_DRILL_URL`)

## 3. Secrets per Fly app

Non-secret configuration (`PORT`, `HOST=::`, `APP_ENV`, `.internal` upstreams, `POSTGRES_DB`,
R2 SDK flags, `API_REPLICA_COUNT=1`, and staging's `DB_RESET_ON_BASELINE_CHANGE=1`) lives in
`fly/<env>/<app>.toml`. Everything sensitive is set with `fly secrets set --stage` before the
first deploy (so the first deploy boots with all secrets present).

### `meridian-flow-db<suffix>`

```bash
fly secrets set --stage --app "meridian-flow-db<suffix>" \
  POSTGRES_PASSWORD="$(openssl rand -base64 24 | tr -d '/+=')" \
  WALG_S3_PREFIX="s3://meridian-flow-backups-<env>/pg" \
  AWS_ENDPOINT="https://<account-id>.r2.cloudflarestorage.com" \
  AWS_ACCESS_KEY_ID="<backups-r2-access-key>" \
  AWS_SECRET_ACCESS_KEY="<backups-r2-secret-key>" \
  HEALTHCHECK_ARCHIVE_URL="https://hc-ping.com/<archive-uuid>" \
  HEALTHCHECK_BACKUP_URL="https://hc-ping.com/<backup-uuid>" \
  HEALTHCHECK_DRILL_URL="https://hc-ping.com/<drill-uuid>"
```

Record `POSTGRES_PASSWORD` for the server's `DATABASE_URL` below. Non-secret WAL-G/R2 settings
(`AWS_REGION=auto`, `AWS_S3_FORCE_PATH_STYLE=true`, `AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED`,
`AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED`) are already in `fly/<env>/db.toml`.

### `meridian-flow-server<suffix>`

Generate `SECRETS_SEALING_KEY` once per environment (`openssl rand -base64 32`) and **store a
copy outside Fly and R2** (e.g. in your password manager). It seals writers' MCP connection
tokens, own provider API keys (via a derived subkey), and Flow MCP bearer tokens. Losing or
rotating it makes every stored API key and MCP token unreadable, forcing every writer to re-enter
their keys and reconnect MCP.

| Secret | Value / notes |
|---|---|
| `DATABASE_URL` | `postgresql://postgres:<POSTGRES_PASSWORD>@meridian-flow-db<suffix>.internal:5432/meridian` (direct over 6PN, never a pooler) |
| `WORKOS_API_KEY`, `WORKOS_CLIENT_ID` | Matching WorkOS environment (`sk_test_` allowed only when `APP_ENV=staging`) |
| `WORKOS_COOKIE_PASSWORD` | `openssl rand -base64 32` (same value on `app`) |
| `WORKOS_REDIRECT_URI` | `https://<host>/api/auth/callback` (same value on `app`) |
| `WORKOS_AUTHKIT_DOMAIN` | WorkOS AuthKit domain for MCP OAuth JWT verification (e.g. `<slug>.authkit.app`) |
| `SECRETS_SEALING_KEY` | `openssl rand -base64 32` — **save outside Fly and R2** |
| `FLOW_GITHUB_TOKEN` | **Required in staging and production** (`NODE_ENV=production` startup guard): public-repositories-only token for writing-pack and agent-package GitHub API reads |
| `FLOW_DEEPINFRA_API_KEY` | **Required**: serves `deepseek-flash` (default and summarizer model); server refuses to start without it |
| `FLOW_ANTHROPIC_API_KEY`, `FLOW_OPENAI_API_KEY`, `FLOW_GEMINI_API_KEY`, `FLOW_DEEPSEEK_API_KEY` | Other model provider keys as enabled |
| `FLOW_TINYFISH_API_KEY`, `FLOW_PARALLEL_API_KEY`, `FLOW_EXA_API_KEY` | Web search and fetch fallback keys |
| `SANDBOX_BACKEND` | `fly` (enables per-writer Fly Sprites over the public Sprites API) |
| `FLY_SPRITES_TOKEN` | Sprites API token (`fly tokens create sprites`) |
| `FLY_SPRITES_PREFIX` | `flow-writer-<env>` |
| `OBJECT_STORE_PROVIDER` | `s3` |
| `S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `S3_BUCKET` | `meridian-flow-<env>` |
| `S3_REGION` | `auto` |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Uploads bucket R2 token (step 2) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PLAN_STANDARD`, `STRIPE_PRICE_PLAN_PREMIUM` | Stripe test mode for staging, live mode for production (step 5) |
| `LIVE_TEST_MODEL` | Staging only, optional (e.g. `deepseek-flash`). Production refuses to start with it set |

### `meridian-flow-app<suffix>`

| Secret | Value / notes |
|---|---|
| `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD`, `WORKOS_REDIRECT_URI` | Same values as `server` |
| `OBJECT_STORE_PROVIDER`, `S3_ENDPOINT`, `S3_REGION` | Same values as `server` (no keys): builds the page's `Content-Security-Policy: img-src` header ([why](./README.md#object-store-variables-on-the-app-service-too)) |
| `MERIDIAN_WWW_ORIGIN` | Leave unset until the landing page is live ([order](../../tools/deploy/.context/CONTEXT.md#putting-the-landing-page-live)) |

### `meridian-flow-ingress<suffix>`

```bash
fly secrets set --stage --app "meridian-flow-ingress<suffix>" \
  INGRESS_ORIGIN_SECRET="$(openssl rand -base64 32)"
```

Keep this value for the Cloudflare Transform Rule in step 4. While `INGRESS_ORIGIN_SECRET` is
unset, Caddy answers 503 to every request.

## 4. Cloudflare

Set up the origin lock and (on staging) Access **before** pointing DNS at Fly so the hostname is
never exposed unlocked.

1. **Origin lock (staging and production).** Rules → Transform Rules → Modify Request Header: for
   hostname `<host>`, set the static header `X-Meridian-Origin-Auth` to `INGRESS_ORIGIN_SECRET`.
   Caddy answers 403 to any request without it (including direct hits to `*.fly.dev`, which Fly
   keeps active while an app has public IPs) and strips the header before proxying.
2. **Access (staging only).** Zero Trust → Access → Applications → Self-hosted. The most specific
   path wins, so create five applications:
   - `<host>` (whole host): **Allow** your email, and **Service Auth** for a service token
     (Access → Service Auth → Create token; used by the smoke check). No Bypass here.
   - `<host>/api/billing/webhooks/stripe`: **Bypass** Everyone (Stripe verifies via signature).
   - `<host>/healthz`: **Bypass** Everyone (release probe).
   - `<host>/mcp`: **Bypass** Everyone (authenticated by WorkOS AuthKit OAuth Bearer JWT or
     hosted Flow MCP token).
   - `<host>/.well-known/oauth-protected-resource*`: **Bypass** Everyone (OAuth PRM discovery for
     MCP clients like Claude Code).
3. **DNS and TLS (staging and production).** In Cloudflare DNS for `<host>`:
   - `A` record → ingress shared IPv4 (step 1), **Proxied** (orange cloud).
   - `AAAA` record → ingress IPv6 (step 1), **Proxied** (orange cloud).
   - `TXT` record `_fly-ownership.<host>` → value from `fly certs setup` (DNS only), and any
     `_acme-challenge.<host>` CNAME it printed, also **DNS only** (grey cloud): proxied, Fly can't
     validate it and the certificate never issues, so Full (strict) fails with a 526.
   - Rules → Configuration Rules → SSL/TLS encryption mode **Full (strict)** for `<host>`.
   - Wait for `fly certs show "<host>" --app "meridian-flow-ingress<suffix>"` to report the
     certificate issued.
4. **Production legacy redirect (production only).** Add a Cloudflare Redirect Rule sending
   `https://app.meridian-flow.com/*` → `https://studio.meridian-flow.com/$1` (301). No Fly app is
   needed for `app.`.

### Landing site (Pages)

Use `<www host>` (`www-staging.meridian-flow.com` for staging, `www.meridian-flow.com` for
production):

1. Create a Direct Upload Pages project (`meridian-flow-www-staging` / `meridian-flow-www`)
   with production branch `main` and no Git connection. Upload a placeholder `index.html`.
2. Attach `<www host>` under Custom domains and wait for TLS to become active **before**
   enabling Access (Cloudflare Pages cannot issue a cert with Access already enabled).
3. On staging only: create a Self-hosted Access application for `<www host>` with the same
   Allow + Service Auth policies (no bypasses), and protect `<project>.pages.dev` and
   `*.<project>.pages.dev`. Verify an anonymous request to all three returns a `302` to
   `cloudflareaccess.com` before letting the workflow upload the real site.

## 5. WorkOS and Stripe

- **WorkOS**: use the staging WorkOS environment for staging and production for production.
  Register redirect URI `https://<host>/api/auth/callback` and sign-out redirects
  `https://<www host>` and `https://<host>/login`. Note the environment's AuthKit domain for
  `WORKOS_AUTHKIT_DOMAIN` (required for `/mcp` OAuth), and turn on client registration for MCP
  clients in AuthKit's configuration (Dynamic Client Registration, and Client ID Metadata
  Documents where offered): Claude Code registers itself there before the sign-in opens.
- **Stripe**: test mode on staging, live mode on production. Follow the
  [Stripe webhook setup](./README.md#stripe-webhook) to bind Prices, create the endpoint on
  `https://<host>/api/billing/webhooks/stripe` (API version `2026-11-18.endive`), and set
  `STRIPE_WEBHOOK_SECRET`.

## 6. GitHub environments and deploy tokens

Create a scoped Fly deploy token covering only the apps that CI deploys (`server`, `app`,
`ingress` — never `db`, which is deployed manually when `tools/postgres/` changes). Combine the
three app deploy tokens under one `FlyV1 ` prefix:

```bash
t_server="$(fly tokens create deploy --app "meridian-flow-server<suffix>" --name "gh-actions-<env>-server" | sed 's/^FlyV1 //')"
t_app="$(fly tokens create deploy --app "meridian-flow-app<suffix>" --name "gh-actions-<env>-app" | sed 's/^FlyV1 //')"
t_ingress="$(fly tokens create deploy --app "meridian-flow-ingress<suffix>" --name "gh-actions-<env>-ingress" | sed 's/^FlyV1 //')"
echo "FlyV1 ${t_server},${t_app},${t_ingress}"
```

### `staging` GitHub environment

Settings → Environments → `staging`, with **Deployment branches** limited to `main`:

| Kind | Name | Value |
|---|---|---|
| secret | `FLY_API_TOKEN` | Combined `FlyV1 ...` token for the 3 staging apps above |
| secret | `CLOUDFLARE_API_TOKEN` | Cloudflare API token with **Account → Cloudflare Pages → Edit** |
| secret | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |
| secret | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | Staging Access service token (step 4) |
| variable | `STAGING_URL` | `https://staging.meridian-flow.com` (no trailing slash) |
| variable | `STAGING_WWW_URL` | `https://www-staging.meridian-flow.com` |
| variable | `STAGING_PAGES_PROJECT` | Staging Pages project name |

### `production` GitHub environment

Settings → Environments → `production`, with **Deployment branches** limited to `main` and
**Required reviewers** enabled (so every production promotion requires manual approval):

| Kind | Name | Value |
|---|---|---|
| secret | `FLY_API_TOKEN` | Combined `FlyV1 ...` token for the 3 production apps |
| secret | `CLOUDFLARE_API_TOKEN` | Cloudflare API token with **Account → Cloudflare Pages → Edit** |
| secret | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |
| variable | `PRODUCTION_URL` | `https://studio.meridian-flow.com` |
| variable | `PRODUCTION_WWW_URL` | `https://www.meridian-flow.com` |
| variable | `PRODUCTION_PAGES_PROJECT` | Production Pages project name |

Pushes to `main` skip staging deploys until the **repository** variable `STAGING_DEPLOY_ENABLED`
(Settings → Secrets and variables → Actions → Variables) is `true`.

## 7. First deploy order

1. **Deploy `db` first** (from the repo root, passing `tools/postgres` as build context):
   ```bash
   fly deploy tools/postgres --config "$PWD/fly/<env>/db.toml" --ha=false --yes
   ```
   The config path is absolute because flyctl resolves `--config` against the
   `tools/postgres` working directory. Verify `pg_bigm` and WAL archiving from `fly ssh console --app "meridian-flow-db<suffix>"`:
   ```sql
   select name, default_version from pg_available_extensions
   where name in ('pg_bigm', 'btree_gin', 'pg_trgm');
   show shared_preload_libraries;
   show archive_mode;
   ```
   All three extensions must appear, `shared_preload_libraries` must include `pg_bigm`, and
   `archive_mode` must be `on`.
2. **Staging deploy via GitHub Actions:** dispatch **Deploy** (`target=staging`) on `main`. It
   runs full CI, builds `server`, `app`, and `ingress` once, pushes them to `registry.fly.io`,
   deploys by digest (`server`'s `release_command` runs `node /app/migrate.mjs` before the new
   server starts), uploads `www` to Pages, and runs `tools/deploy/smoke-check.sh`.
3. **Enable push deploys (staging):** once the manual dispatch and acceptance checks pass, set
   repository variable `STAGING_DEPLOY_ENABLED=true`.
4. **Promote to production (only after staging passes acceptance):** copy the verified digest refs
   (`registry.fly.io/meridian-flow-{server,app,ingress}-staging@sha256:...`) from the staging
   workflow run's summary and dispatch **Deploy** with `target=production` and those exact refs.
   The workflow deploys `server` first (running migrations), then `app`, then `ingress`, and
   verifies `/healthz`, `/api/models`, and `/ws/loro`.

## 8. Acceptance checks

Run these on staging before enabling production, and again on production right after its first
deploy:

1. **Origin lock and Access (staging):**
   - `curl -i https://meridian-flow-ingress-staging.fly.dev/` returns `403 Not through Cloudflare`.
   - `curl -i https://<host>/` without Access headers redirects (`302`) to `cloudflareaccess.com`.
   - `curl -i https://<host>/healthz` returns `200` with the expected release JSON.
2. **MCP end to end with real Claude Code OAuth:**
   - Connect Claude Code to `https://<host>/mcp`.
   - Confirm `/.well-known/oauth-protected-resource/mcp` resolves without hitting Access and
     WorkOS AuthKit OAuth completes in the browser.
   - Run an MCP session (`space` list/open, read a document, make an edit) and confirm the edit
     appears in the Flow web app with an Undo handle.
3. **Own API key (BYO) across server restart:**
   - Open Settings → API Keys, save a real provider API key, and run a chat turn on that key.
   - Restart the server machine:
     ```bash
     fly machine restart --app "meridian-flow-server<suffix>"
     ```
   - Run a second turn on the same saved key and confirm it decrypts and succeeds (proves
     `SECRETS_SEALING_KEY` persists across restarts and decrypts sealed rows).
4. **Backups and restore drill:**
   - Trigger a manual base backup and restore drill inside `meridian-flow-db<suffix>` (see
     `tools/postgres/` backup docs) and confirm all three Healthchecks.io checks turn green.

## 9. Cost

Fly.io `iad` list prices (read 2026-12-17):

| App | Staging | Production |
|---|---|---|
| `meridian-flow-ingress` (`shared-cpu-1x`, 256 MB) | $2.19/mo | $2.19/mo |
| `meridian-flow-app` (`shared-cpu-1x`, 1 GB) | $6.70/mo | $6.70/mo |
| `meridian-flow-server` (`shared-cpu-2x`, 2 GB) | $13.39/mo | $13.39/mo |
| `meridian-flow-db` (`shared-cpu-2x`, 1 GB staging / 2 GB prod) | ~$8/mo | $13.39/mo |
| Volume `pg_data` (10 GB, $0.15/GB-mo; first 10 GB snapshots free) | $1.50/mo | $1.50/mo |
| **Total** | **~$25–32/mo** | **~$37/mo + volume** |

Cloudflare R2 (first 10 GB-mo storage, 1M writes, 10M reads free; zero egress), Cloudflare Pages
(Free plan), and Healthchecks.io (Free plan, up to 20 checks) add $0 at launch scale. Shared
CPUs cap Fly volume IO at 16 MiB/s; move `db` to `performance-1x` ($33/mo) if checkpoints or
base backups hit that cap.
