# Stand up staging and production on Fly.io and Cloudflare

For the owner, once per environment. Staging comes first and validates the full Fly.io shape;
production waits until staging passes every acceptance check below. Afterwards, pushes to `main`
deploy changed services to staging automatically, and production promotes staging's exact image
digests by manual dispatch ([`deploy.yml`](../../.github/workflows/deploy.yml)).

```text
browser ─▶ Cloudflare (SSL Full strict, adds X-Meridian-Origin-Auth; Access on staging)
             └─▶ meridian-flow-app[-staging] (only public app; Caddy on :8080)
                   ├─▶ 127.0.0.1:3000                                     /, /api/auth/callback (Node SSR)
                   └─▶ meridian-flow-server[-staging].flycast:80          /api/*, /ws/*, /mcp, /.well-known/oauth-protected-resource*
                         └─▶ meridian-flow-db[-staging].internal:5432     (Postgres 19 + pg_bigm + WAL-G → R2 backups bucket)
browser ─▶ Cloudflare Pages (www)
browser, model providers ─▶ R2 uploads bucket (signed links the server issues)
```

Three Fly machines per environment (`app`, `server`, `db`) on an environment-specific private
network (`meridian-flow-staging` or `meridian-flow-production`), so staging cannot reach
production's database:

- Only `meridian-flow-app[-staging]` gets public IP addresses. Caddy runs inside the app machine as
  its entry, enforces the origin lock, serves app routes from localhost (`127.0.0.1:3000`), and
  proxies server routes to `meridian-flow-server[-staging].flycast`.
- `meridian-flow-server[-staging]` has only a private Flycast IPv6 address (no public IPs). Both
  Caddy and the app's SSR calls (`MERIDIAN_API_ORIGIN`) reach it at `.flycast`, so Fly's proxy
  automatically wakes a stopped staging server on demand.
- `meridian-flow-db[-staging]` has no IPs at all (`.internal:5432` only) and never auto-stops, so
  WAL archiving, daily backups, and weekly restore drills keep running.

App configs live in [`fly/staging/`](../../fly/staging/) and [`fly/production/`](../../fly/production/).

Substitute `<env>` (`staging` or `production`), `<suffix>` (`-staging` for staging, empty for
production), `<host>` (e.g. `staging-studio.meridian-flow.com` or `studio.meridian-flow.com`), and
`<www host>` (e.g. `staging-www.meridian-flow.com` or `www.meridian-flow.com`). Hostnames are
`<product>.meridian-flow.com` in production and `staging-<product>.meridian-flow.com` on staging:
one level under the zone, because Cloudflare's free edge certificate covers only
`*.meridian-flow.com`, and the `staging-` prefix keeps staging's hosts together in DNS.

## 1. Fly.io apps, volume, IPs, and certificate

All apps live in Fly org `personal`, region `iad`, on an isolated private network per environment:

```bash
for svc in db server app; do
  fly apps create "meridian-flow-${svc}<suffix>" --org personal --network "meridian-flow-<env>"
done
```

Because the apps live on a custom private network (`meridian-flow-<env>`), always pass
`--app <name>` when running `fly ssh console` or `fly proxy` (for example,
`fly proxy 5432 --app meridian-flow-db-staging`); without `--app`, `fly proxy` defaults to the
org's default network and cannot resolve apps on the custom network.

### Database volume

Create one volume in `iad` with daily snapshots retained for 5 days (3 GB for staging, 10 GB for
production; Fly keeps the first 10 GB of snapshots free, and auto-extend is configured in
`fly/<env>/db.toml`):

```bash
# Use --size 3 for staging, --size 10 for production.
fly volumes create pg_data \
  --app "meridian-flow-db<suffix>" \
  --region iad \
  --size 3 \
  --snapshot-retention 5 \
  --yes
```

### Public IPs and TLS certificate (`app` only) and Flycast IP (`server` only)

Allocate a shared IPv4 (free) and a dedicated IPv6 (free) on `app` only, register the custom
hostname, and allocate a **private** Flycast IPv6 on `server` inside the environment's custom
network:

```bash
fly ips allocate-v4 --shared --app "meridian-flow-app<suffix>"
fly ips allocate-v6 --app "meridian-flow-app<suffix>"
fly certs add "<host>" --app "meridian-flow-app<suffix>"
fly certs setup "<host>" --app "meridian-flow-app<suffix>"

fly ips allocate-v6 --private --network "meridian-flow-<env>" --app "meridian-flow-server<suffix>"
```

Note the IPv4, IPv6, and every validation record `fly certs setup` prints (the
`_fly-ownership.<host>` TXT, and an `_acme-challenge.<host>` CNAME if it lists one) for step 4
(Cloudflare DNS). Verify IP isolation:

```bash
fly ips list --app "meridian-flow-db<suffix>"
fly ips list --app "meridian-flow-server<suffix>"
```

`db` must print no allocated addresses; `server` must print **only** its `private_v6` Flycast
address (no public IPv4 or IPv6). CI always deploys `server` with `--no-public-ips` so flyctl
never allocates public IPs for its `[http_service]`.

## 2. R2 buckets and backup alert Worker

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

3. **Backup alert Worker (`meridian-flow-backup-monitor`):**
   Postgres backup jobs write JSON heartbeats (`heartbeats/{archive,backup,drill}.json`) to the
   backups bucket instead of calling an external monitoring vendor. One Cloudflare Worker
   ([`tools/backup-monitor/`](../../tools/backup-monitor/README.md)) runs on a 5-minute cron, checks
   heartbeats against their thresholds (`archive` 15 min, `backup` 26 h, `drill` 7 d + 6 h), and
   emails on failure, staleness, or recovery via Email Routing's `send_email` binding. A second
   cron runs every Monday at 13:00 UTC to email a weekly summary of each enabled environment and
   each job's last `ok` time (noting any failure in the past 7 days; silent while no environment is
   enabled); once enabled, a missing Monday email means check the Worker.
   - Confirm Email Routing is enabled on `meridian-flow.com` and your alert address is a verified
     destination (`cf email-routing addresses list`).
   - Deploy once from `tools/backup-monitor/` (`pnpm install`, then `cf deploy --no-provision --secrets-file ...`
     with `ALERT_TO_EMAIL=<verified-email>` and a random `MONITOR_TOKEN`; the README has the commands).
   - Enable `<env>` in `ENABLED_ENVIRONMENTS` in `tools/backup-monitor/cloudflare.config.ts` (and
     uncomment `BACKUPS_PRODUCTION` once `meridian-flow-backups-production` exists) **after** the
     database has backups configured and has written its initial heartbeats, then redeploy with
     `cf deploy --no-provision`. See [`tools/backup-monitor/README.md`](../../tools/backup-monitor/README.md)
     for how to test an alert and recovery email.

## 3. Secrets per Fly app

Non-secret configuration (`PORT`, `INGRESS_PORT`, `HOST`, `APP_ENV`, `.flycast` API origin,
`POSTGRES_DB`, and R2 SDK flags)
lives in `fly/<env>/<app>.toml`. Everything sensitive is set with `fly secrets set --stage` before
the first deploy (so the first deploy boots with all secrets present).

Deployments never wipe a database. The baseline was frozen on 2026-12-17, so
migrations merged to `main` only add, and staging and production keep their data across deploys.
The `server` release step applies pending migrations; a migration that fails leaves the previous
schema in place and the release stops. If it stops with a migration history mismatch,
investigate and repair it by hand; never wipe the schema.

### `meridian-flow-db<suffix>`

```bash
fly secrets set --stage --app "meridian-flow-db<suffix>" \
  POSTGRES_PASSWORD="$(openssl rand -base64 24 | tr -d '/+=')" \
  WALG_S3_PREFIX="s3://meridian-flow-backups-<env>/pg" \
  AWS_ENDPOINT="https://<account-id>.r2.cloudflarestorage.com" \
  AWS_ACCESS_KEY_ID="<backups-r2-access-key>" \
  AWS_SECRET_ACCESS_KEY="<backups-r2-secret-key>"
```

Record `POSTGRES_PASSWORD` for the server's `DATABASE_URL` below. Non-secret settings
(`APP_ENV`, `POSTGRES_DB`, `AWS_REGION=auto`, `AWS_S3_FORCE_PATH_STYLE=true`,
`AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED`, `AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED`)
are already in `fly/<env>/db.toml`.

### `meridian-flow-server<suffix>`

Generate `SECRETS_SEALING_KEY` once per environment (`openssl rand -base64 32`) and **store a
copy outside Fly and R2** (e.g. in your password manager). It seals writers' MCP connection
tokens, own provider API keys (via a derived subkey), and Flow MCP bearer tokens. Losing or
rotating it makes every stored API key and MCP token unreadable, forcing every writer to re-enter
their keys and reconnect MCP.

The first server boot against a database stores a **key check value** in it
(`secrets_sealing_key_check`: an HMAC of a fixed label under the key, which does not reveal the
key). Every later boot compares the running key with it; with `NODE_ENV=production` a different
key fails startup with `SECRETS_SEALING_KEY does not belong to this database`, so a deploy with a
wrong key never serves and Fly keeps the previous machine. Never delete that row to get past the
error: set the key saved for this database. The weekly restore drill checks the restored database
carries the same value as live; the saved copy of the key is proven by hand, after setting the
secret and every few months, against the live database:

```bash
fly proxy 15432:5432 -a meridian-flow-db<suffix>     # in another terminal
read -rs SAVED_KEY                                    # paste the password-manager copy
SECRETS_SEALING_KEY="$SAVED_KEY" \
  DATABASE_URL="postgresql://postgres:<POSTGRES_PASSWORD>@localhost:15432/meridian" \
  pnpm sealing-key:check                              # prints match or mismatch, never the key
unset SAVED_KEY
```

Rotation is not supported. Rotating would need every sealed value (`provider_credentials`, MCP
connection tokens, Flow MCP bearer tokens) opened with the old key and resealed under the new one,
and the check value replaced, in one transaction, then the new key deployed and saved.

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
| `FLOW_ANTHROPIC_API_KEY`, `FLOW_OPENAI_API_KEY`, `FLOW_GEMINI_API_KEY`, `FLOW_DEEPSEEK_API_KEY`, `FLOW_OPENROUTER_API_KEY` | Other model provider keys as enabled |
| `FLOW_TINYFISH_API_KEY`, `FLOW_PARALLEL_API_KEY`, `FLOW_EXA_API_KEY` | Web search and fetch fallback keys |
| `FLY_SPRITES_TOKEN` | Narrowed Sprites API token: `fly tokens create sprites --org personal --name flow-<env>-server --name-prefix flow-writer-<env>- --expiry 8760h` (never `--max-sprites`). Non-secret `SANDBOX_BACKEND=fly` and `FLY_SPRITES_PREFIX=flow-writer-<env>-` live in `fly/<env>/server.toml` |
| `S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` (setting it selects R2 storage; unset, the server stores uploads on local disk) |
| `S3_BUCKET` | `meridian-flow-<env>` |
| `S3_REGION` | Optional; defaults to `auto`, which R2 expects |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Uploads bucket R2 token (step 2) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PLAN_STANDARD` | Stripe test mode for staging, live mode for production (step 5) |
| `LIVE_TEST_MODEL` | Staging only, optional (e.g. `deepseek-flash`). Production refuses to start with it set |

### `meridian-flow-app<suffix>`

| Secret | Value / notes |
|---|---|
| `INGRESS_ORIGIN_SECRET` | `openssl rand -base64 32` — keep for the Cloudflare Transform Rule in step 4. While unset, Caddy answers 503 to every request |
| `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD`, `WORKOS_REDIRECT_URI` | Same values as `server` |
| `S3_ENDPOINT` | Same value as `server` (no keys): builds the page's `Content-Security-Policy: img-src` header ([why](./README.md#object-store-variables-on-the-app-service-too)) |
| `MERIDIAN_WWW_ORIGIN` | Leave unset until the landing page is live ([order](../../tools/deploy/.context/CONTEXT.md#putting-the-landing-page-live)) |

## 4. Cloudflare

Set up the origin lock and (on staging) Access **before** pointing DNS at Fly so the hostname is
never exposed unlocked. Rulesets, zone settings, DNS, and Zero Trust Access applications can all be
managed through the `cf` CLI (`cf cli search "<task>"`) or the Cloudflare dashboard.

1. **Origin lock (staging and production).** Rules → Transform Rules → Modify Request Header: for
   hostname `<host>`, set the static header `X-Meridian-Origin-Auth` to `INGRESS_ORIGIN_SECRET`.
   Caddy answers 403 to any request without it (including direct hits to `*.fly.dev`, which Fly
   keeps active while an app has public IPs) and strips the header before proxying.
2. **Access (staging only).** Zero Trust → Access → Applications → Self-hosted. The most specific
   path wins, so create six applications:
   - `<host>` (whole host): **Allow** your email, and **Service Auth** for a service token
     (Access → Service Auth → Create token; used by the smoke check). No Bypass here.
   - `<host>/api/billing/webhooks/stripe`: **Bypass** Everyone (Stripe verifies via signature).
   - `<host>/healthz`: **Bypass** Everyone (release probe).
   - `<host>/mcp`: **Bypass** Everyone (authenticated by WorkOS AuthKit OAuth Bearer JWT or
     hosted Flow MCP token).
   - `<host>/.well-known/oauth-protected-resource*`: **Bypass** Everyone (OAuth PRM discovery for
     MCP clients like Claude Code).
   - `<host>/.well-known/oauth-authorization-server` and `<host>/.well-known/openid-configuration`:
     **Bypass** Everyone. Some MCP clients (Claude's custom connectors) look for authorization-server
     metadata on the MCP host before reading PRM; behind Access they get Access's login page and
     report "Couldn't detect the sign-in method". Bypassed, the app answers 404 and the client
     follows PRM to AuthKit.
3. **DNS and TLS (staging and production).** In Cloudflare DNS for `<host>`:
   - `A` record → `app` shared IPv4 (step 1), **Proxied** (orange cloud).
   - `AAAA` record → `app` IPv6 (step 1), **Proxied** (orange cloud).
   - `TXT` record `_fly-ownership.<host>` → value from `fly certs setup` (DNS only), and any
     `_acme-challenge.<host>` CNAME it printed, also **DNS only** (grey cloud): proxied, Fly can't
     validate it and the certificate never issues, so Full (strict) fails with a 526.
   - Rules → Configuration Rules → SSL/TLS encryption mode **Full (strict)** for `<host>`.
   - Wait for `fly certs show "<host>" --app "meridian-flow-app<suffix>"` to report the
     certificate issued.
4. **Production legacy redirect (production only).** Add a Cloudflare Redirect Rule sending
   `https://app.meridian-flow.com/*` → `https://studio.meridian-flow.com/$1` (301). No Fly app is
   needed for `app.`.

### Landing site (Pages)

Use `<www host>` (`staging-www.meridian-flow.com` for staging, `www.meridian-flow.com` for
production):

1. Create a Direct Upload Pages project (staging's is `meridian-www-staging`; production's `meridian-flow-www`)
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
  Also add `https://<host>/mcp` to the environment's allowed MCP resources (resource
  indicators): AuthKit answers an authorize request for any other resource with `invalid_target`,
  and the client gives up before the sign-in page opens. Changing `<host>` means updating this.
- **Stripe**: test mode on staging, live mode on production. Follow the
  [Stripe webhook setup](./README.md#stripe-webhook) to bind Prices, create the endpoint on
  `https://<host>/api/billing/webhooks/stripe` (API version `2026-11-18.endive`), and set
  `STRIPE_WEBHOOK_SECRET`.

## 6. GitHub environments and deploy tokens

- **Staging** uses a combined app-scoped deploy token covering only `server` and `app` (never `db`,
  which is deployed manually when `tools/postgres/` changes):
  ```bash
  t_server="$(fly tokens create deploy --app meridian-flow-server-staging --name gh-actions-staging-server | sed 's/^FlyV1 //')"
  t_app="$(fly tokens create deploy --app meridian-flow-app-staging --name gh-actions-staging-app | sed 's/^FlyV1 //')"
  echo "FlyV1 ${t_server},${t_app}"
  ```
- **Production** promotes digest-pinned images from staging's Fly registry repos
  (`registry.fly.io/meridian-flow-{server,app}-staging:...`). App-scoped deploy tokens for the
  production apps alone cannot pull another app's registry images, so production uses an org-scoped
  deploy token (with an expiry, behind the `production` GitHub environment's required reviewers):
  ```bash
  fly tokens create org --org personal --name gh-actions-production --expiry 8760h
  ```
  The first production promotion confirms cross-app registry pulls with this token.

### `staging` GitHub environment

Settings → Environments → `staging`, with **Deployment branches** limited to `main`:

| Kind | Name | Value |
|---|---|---|
| secret | `FLY_API_TOKEN` | Combined `FlyV1 ...` token for `meridian-flow-server-staging` and `meridian-flow-app-staging` |
| secret | `FLY_SPRITES_ADMIN_TOKEN` | Unrestricted Fly Sprites token (`fly tokens create sprites --org personal --name flow-ci-staging-sprites-admin --expiry 8760h`) used to prepare and prune staging golden Sprites |
| secret | `CLOUDFLARE_API_TOKEN` | Cloudflare API token with **Account → Cloudflare Pages → Edit** |
| secret | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |
| secret | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | Staging Access service token (step 4) |
| variable | `STAGING_URL` | `https://staging-studio.meridian-flow.com` (no trailing slash) |
| variable | `STAGING_WWW_URL` | `https://staging-www.meridian-flow.com` |
| variable | `STAGING_PAGES_PROJECT` | Staging Pages project name |

### `production` GitHub environment

Settings → Environments → `production`, with **Deployment branches** limited to `main` and
**Required reviewers** enabled (so every production promotion requires manual approval):

| Kind | Name | Value |
|---|---|---|
| secret | `FLY_API_TOKEN` | Org-scoped `FlyV1 ...` token (`fly tokens create org`) so production can pull staging's images |
| secret | `FLY_SPRITES_ADMIN_TOKEN` | Unrestricted Fly Sprites token (`fly tokens create sprites --org personal --name flow-ci-production-sprites-admin --expiry 8760h`) used to prepare and prune production golden Sprites behind the `production` approval gate |
| secret | `CLOUDFLARE_API_TOKEN` | Cloudflare API token with **Account → Cloudflare Pages → Edit** |
| secret | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |
| variable | `PRODUCTION_URL` | `https://studio.meridian-flow.com` (required: promotion stops before deploying if unset) |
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
   `tools/postgres` working directory. Verify `pg_bigm` and WAL archiving from
   `fly ssh console --app "meridian-flow-db<suffix>"`:
   ```sql
   select name, default_version from pg_available_extensions
   where name in ('pg_bigm', 'btree_gin', 'pg_trgm');
   show shared_preload_libraries;
   show archive_mode;
   ```
   All three extensions must appear, `shared_preload_libraries` must include `pg_bigm`, and
   `archive_mode` must be `on`.
2. **Staging deploy via GitHub Actions:** dispatch **Deploy** (`target=staging`) on `main`. It
   runs full CI, builds `server` and `app` once, pushes them to `registry.fly.io`, deploys by
   digest (`server`'s `release_command` runs `node /app/migrate.mjs` before the new server starts,
   with `--no-public-ips`), uploads `www` to Pages, and runs `tools/deploy/smoke-check.sh`.
3. **Enable push deploys (staging):** once the manual dispatch and acceptance checks pass, set
   repository variable `STAGING_DEPLOY_ENABLED=true`.
4. **Promote to production (only after staging passes acceptance):** copy the verified promotion
   refs (`registry.fly.io/meridian-flow-{server,app}-staging:<release>@sha256:...`) from the
   staging workflow run's summary and dispatch **Deploy** with `target=production` and those exact
   refs. The workflow deploys `server` first (running migrations), then `app`, and verifies
   `/healthz` (status and release), `/api/models` (status and release), and `/ws/loro` (101).
   Because `www` bakes `MERIDIAN_APP_ORIGIN` into its prerendered HTML, `deploy_www=true` rebuilds
   the landing site from the commit you dispatch rather than copying staging's HTML — dispatch from
   the commit staging proved.

## 8. Acceptance checks

Run these on staging before enabling production, and again on production right after its first
deploy:

1. **Origin lock and Access (staging):**
   - `curl -i https://meridian-flow-app-staging.fly.dev/` returns `403 Not through Cloudflare`.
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
   - Trigger a manual base backup, archive check, and restore drill inside
     `meridian-flow-db<suffix>` (see [`tools/postgres/README.md`](../../tools/postgres/README.md)),
     confirm all three `heartbeats/{archive,backup,drill}.json` objects appear in
     `meridian-flow-backups-<env>` with `"status":"ok"`, and enable `<env>` in
     [`tools/backup-monitor/`](../../tools/backup-monitor/README.md).

## 9. Cost

Fly.io `iad` list prices (read 2026-12-17):

| App | Staging (auto-stop on `app` and `server`) | Production (always on) |
|---|---|---|
| `meridian-flow-app` (includes Caddy) | `shared-cpu-1x`, 512 MB (~$4/mo busy; $0 idle) | `shared-cpu-1x`, 1 GB ($6.70/mo) |
| `meridian-flow-server` | `shared-cpu-1x`, 1 GB ($6.70/mo busy; $0 idle) | `shared-cpu-2x`, 2 GB ($13.39/mo) |
| `meridian-flow-db` (never auto-stops) | `shared-cpu-1x`, 512 MB (~$4/mo) | `shared-cpu-2x`, 2 GB ($13.39/mo) |
| Volume `pg_data` ($0.15/GB-mo; first 10 GB snapshots free) | 3 GB ($0.45/mo) | 10 GB ($1.50/mo) |
| **Total** | **~$5/mo idle, ~$17/mo busy** | **~$33.50/mo + volume (~$35/mo)** |

Cloudflare R2 (first 10 GB-mo storage, 1M writes, 10M reads free; zero egress), Cloudflare Pages
(Free plan), and Cloudflare Workers + Email Routing (Free plan) add $0 at launch scale. Shared
CPUs cap Fly volume IO at 16 MiB/s; move `db` to `performance-1x` ($33/mo) if checkpoints or
base backups hit that cap.
