# Stand up staging on Railway behind Cloudflare

For the owner, once. Afterwards every push to `main` deploys by itself
([`deploy-staging.yml`](../../.github/workflows/deploy-staging.yml)). The target shape is in the KB's
[hosting page](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/architecture/hosting.md); this is
the staging slice of it: five Railway services, one public origin, nobody but you reaching it.

```text
browser ─▶ Cloudflare (Access, adds X-Meridian-Origin-Auth) ─▶ ingress (Caddy) ─┬─▶ app      /, /api/auth/callback
                                                                                ├─▶ server   /api/*, /ws/*
                                                                                └─ postgres (private) ◀─ server
www is its own service and its own hostname.
```

Production does not exist yet: no workflow deploys to it, and nothing here promotes a staging build.
Do not generate a `*.up.railway.app` domain for `ingress` (below says why).

## 1. Railway project

1. Create a project with an environment named `staging`. Connect nothing to GitHub except `postgres` (step 3).
2. Create the services `server`, `app`, `www`, `ingress` as **empty services** (the workflow uploads their code) and `postgres`.
   The workflow addresses them by these names.
3. For `server`, `app`, `www`, `ingress`, set the service variable `RAILWAY_DOCKERFILE_PATH`:

   | Service | `RAILWAY_DOCKERFILE_PATH` |
   |---|---|
   | `server` | `apps/server/Dockerfile` |
   | `app` | `apps/app/Dockerfile` |
   | `www` | `apps/www/Dockerfile` |
   | `ingress` | `tools/deploy/ingress/Dockerfile` |

4. `server` only, in its settings: **Pre-deploy command** `node /app/migrate.mjs`, and **draining seconds** 30
   (Railway's default is 0). The pre-deploy command applies the schema baseline with the service's `DATABASE_URL`
   before the new server starts; the deploy stops if it fails. Without it the server boots against an empty
   database. Also attach a **volume** to `server` mounted at `/data` (uploaded files; `LOCAL_OBJECT_STORE_DIR` below).
5. Run a **single replica** of `server` (see the hosting page: it holds the Postgres `LISTEN` session and Loro rooms).

## 2. Postgres

`postgres` is our image, not Railway's template: stock Postgres lacks `pg_bigm`
([why](./README.md#production-postgres-needs-the-pg_bigm-image)).

1. Source: this GitHub repository, branch `main`, **root directory** `tools/postgres`, watch path `/tools/postgres/**`
   (so only a change to the image redeploys it).
2. Variables: `POSTGRES_PASSWORD` (random), `POSTGRES_DB=meridian`. No `PGDATA`: the image uses the Postgres 18+ layout, as in dev
   ([#1983](https://github.com/haowjy/meridian-flow/pull/1983) moves `tools/postgres` onto it).
3. Volume mounted at `/var/lib/postgresql` (not `.../data`). Do not set a start command: it would replace the image's
   `shared_preload_libraries=pg_bigm` flag.
4. After the first deploy, check from the Railway shell or `railway connect`:
   `select name from pg_available_extensions where name in ('pg_bigm','btree_gin','pg_trgm')` returns three rows and
   `show shared_preload_libraries` includes `pg_bigm`.

There is no backup or recovery for this database yet, which is fine while staging holds nothing worth keeping.

## 3. Service variables

Reference another service's variable with Railway's `${{service.VAR}}` syntax. `*.railway.internal` names are
Railway's private network. If a service does not answer on it, add `HOST=::` to that service (the private network
may be IPv6-only).

| Service | Variable | Value |
|---|---|---|
| `server` | `APP_ENV` | `staging` |
| | `PORT` | `4000` |
| | `DATABASE_URL` | `postgresql://postgres:${{postgres.POSTGRES_PASSWORD}}@postgres.railway.internal:5432/meridian` (direct, never a pooler) |
| | `WORKOS_API_KEY`, `WORKOS_CLIENT_ID` | the **WorkOS staging environment's** keys (step 5) |
| | `WORKOS_COOKIE_PASSWORD` | `openssl rand -base64 32` |
| | `WORKOS_REDIRECT_URI` | `https://<staging host>/api/auth/callback` |
| | `MCP_TOKEN_KEY` | `openssl rand -base64 32` |
| | `OBJECT_STORE_PROVIDER` | `local` |
| | `LOCAL_OBJECT_STORE_DIR` | `/data/objects` |
| | `OBJECT_STORE_SIGNING_SECRET` | `openssl rand -base64 32` |
| | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PLAN_FREE`, `STRIPE_PRICE_PLAN_STANDARD`, `STRIPE_PRICE_PLAN_PREMIUM` | Stripe **test mode** (step 5) |
| | `FLOW_DEEPINFRA_API_KEY` | **required** once [#1990](https://github.com/haowjy/meridian-flow/pull/1990) (models config) merges: DeepInfra then serves the default model `deepseek-flash`, and after that the server **refuses to start** in production without the default model's host key (no mock fallback). Set it now regardless |
| | `FLOW_DEEPSEEK_API_KEY` (and any other `FLOW_*_API_KEY`) | other model provider keys; optional `LIVE_TEST_MODEL=deepseek-flash` sends every call to that model |
| `app` | `APP_ENV` | `staging` |
| | `PORT` | `3000` |
| | `MERIDIAN_API_ORIGIN` | `http://server.railway.internal:4000` |
| | `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD`, `WORKOS_REDIRECT_URI` | same values as `server` |
| | `MERIDIAN_WWW_ORIGIN` | leave unset until the landing page is live ([order](../../tools/deploy/.context/CONTEXT.md#putting-the-landing-page-live)) |
| | object-store variables | none while `OBJECT_STORE_PROVIDER=local` (the CSP lists them only for `s3`) |
| `www` | `PORT` | `3001` |
| | `MERIDIAN_APP_ORIGIN` | `https://<staging host>` |
| `ingress` | `PORT` | `8080` |
| | `APP_UPSTREAM` | `app.railway.internal:3000` |
| | `SERVER_UPSTREAM` | `server.railway.internal:4000` |
| | `INGRESS_ORIGIN_SECRET` | a random string (step 4) |

The workflow sets `MERIDIAN_RELEASE` on each service itself: it is the commit the build came from, baked into the
bundle and reported by the smoke check.

## 4. Cloudflare

`<staging host>` is a hostname on your Cloudflare zone, e.g. `staging.example.com`.

1. **Ingress domain.** In Railway, on `ingress` only, add the **custom domain** `<staging host>` (target port 8080) and
   create the CNAME it asks for in Cloudflare, proxied (orange cloud). Set the zone's SSL/TLS mode to **Full (strict)**.
   Do not generate a `*.up.railway.app` domain for `ingress`: that address would reach Caddy without Cloudflare, and
   the origin lock below is a second line, not the first. Whether Railway issues its certificate behind the proxy was
   not tried here; if issuance stalls, turn the proxy off until it succeeds, then on again.
2. **Origin lock.** Rules → Transform Rules → Modify Request Header: for hostname `<staging host>`, set the static
   header `X-Meridian-Origin-Auth` to the same value as `INGRESS_ORIGIN_SECRET`. Caddy answers 403 to any request
   without it, and removes it before proxying. Use the same mechanism for production later.
3. **Access** (Zero Trust → Access → Applications → Self-hosted) for `<staging host>`:
   - Policy **Allow**: your email.
   - Policy **Bypass**, for paths `/api/billing/webhooks/*` and `/healthz`: Stripe cannot log in. The webhook route
     checks Stripe's signature itself.
   - Policy **Service Auth** for a service token (Access → Service Auth → Create token): the smoke check sends it.
4. Point `www` at its own hostname the same way (a custom domain on the `www` service) when the landing page goes live.

## 5. WorkOS and Stripe

- **WorkOS**: create a separate **staging environment** (not the production one). Register the redirect URI
  `https://<staging host>/api/auth/callback` and the sign-out redirects (the landing page and the app origin). The
  server accepts a `sk_test_` key when `APP_ENV=staging`.
- **Stripe**: use **test mode** only. Create the three plans' prices and put their ids in `STRIPE_PRICE_PLAN_*`.
  Add a webhook endpoint `https://<staging host>/api/billing/webhooks/stripe` (the Access bypass above lets it in) for
  `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `invoice.paid`, and put its signing
  secret in `STRIPE_WEBHOOK_SECRET`. The test endpoint is its own; never reuse production's.

## 6. GitHub

Create the repository environment `staging` (Settings → Environments) with:

| Kind | Name | Value |
|---|---|---|
| secret | `RAILWAY_TOKEN` | a Railway **project token** for the `staging` environment (Project → Settings → Tokens) |
| secret | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | the Access service token |
| variable | `STAGING_URL` | `https://<staging host>` |

Then dispatch **Deploy Staging** from the Actions tab (or merge anything to `main`). A missing `RAILWAY_TOKEN` fails
the job at its first step, a missing `STAGING_URL` or release fails the smoke check by name, and the smoke job stays red
until the origin reports the commit: both services running that release, and a websocket upgrade at `/ws/loro`
answered by the server. The project token's ability to set variables with `--skip-deploys` was not tried here; if
Railway refuses, the first deploy shows it.

## Known limits

- **Uploads above about 100 MB fail on staging.** Cloudflare's proxy caps request bodies at 100 MB on the Free and Pro
  plans, and uploads stream through it to the server (whose own limit is 200 MiB). Not fixed here.
- Client IP: Caddy overwrites `X-Forwarded-For` with `CF-Connecting-IP` when `INGRESS_ORIGIN_SECRET` is set (the lock proves
  Cloudflare sent the request), and with its TCP peer otherwise. The server's rate limiter reads the last entry, so
  this must stay an overwrite. Which address Railway's edge presents when the lock is off was not checked.
- One server replica, no backup of Postgres, no schema check at readiness (see the hosting page).

## Secrets

Railway disclosed in October 2026 that environment variables may have been exposed. **Rotate any secret that was stored
in Railway before 2026-10-21** (none should exist for this new project; do not reuse keys from an older one). Never
generate a `*.up.railway.app` domain for `ingress`: it would bypass Cloudflare Access entirely, and the origin lock is
only a second line.

## Cost

Railway bills a plan fee plus metered usage; the fee is credited against usage. From
[Railway's pricing page](https://docs.railway.com/pricing/plans) (read 2026-11-30): **Hobby $5/month** (includes $5 of
usage), **Pro $20/month** (includes $20). Usage: $20 per vCPU-month, $10 per GB-RAM-month, $0.15 per GB-month of
volume, $0.05 per GB of egress.

My estimate for this shape at idle-to-light use (a guess at average draw, not a measurement): `server` 0.5 GB / 0.2 vCPU
≈ $9, `app` 0.4 GB / 0.1 vCPU ≈ $6, `postgres` 0.5 GB / 0.1 vCPU ≈ $7, `www` and `ingress` ≈ $1–2 each, volumes (a few GB)
under $1: about **$25 a month of usage, so roughly $25–30 on Hobby** after the credit. Real usage varies with
traffic; check the first week's bill on Railway's usage page.

Also unknown: Railway disclosed in October 2026 that customer environment variables may have been exposed, and some
networks block its addresses ([#1226](https://github.com/haowjy/meridian-flow/issues/1226)). Staging holds test-mode and
staging-environment keys only, so a leak costs little here.
