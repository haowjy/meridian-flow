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
Only `ingress` gets a public domain, and only after Access is in place (step 4 gives the order).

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
   ([`tools/postgres`](../../tools/postgres/Dockerfile)).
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
| | `FLOW_DEEPINFRA_API_KEY` | **required**: DeepInfra serves the default model `deepseek-flash`, and the production server **refuses to start** without the default model's host key (no mock fallback) |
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
| | `INGRESS_ORIGIN_SECRET` | **required**: `openssl rand -base64 32` (step 4). While it is unset, every request gets a 503 naming it |

The workflow sets `MERIDIAN_RELEASE` on each service itself: it is the commit the build came from, baked into the
bundle and reported by the smoke check.

## 4. Cloudflare

`<staging host>` is a hostname on your Cloudflare zone, e.g. `staging.example.com`. Order matters: the host is public
the moment Railway serves it, so set up the lock and Access first and add the domain last.

1. **Origin lock.** Set `INGRESS_ORIGIN_SECRET` on `ingress` (step 3). Rules → Transform Rules → Modify Request Header:
   for hostname `<staging host>`, set the static header `X-Meridian-Origin-Auth` to that value. Caddy answers 403 to any
   request without it, removes it before proxying, and answers 503 to everything while the variable is unset. Railway's
   edge routes by hostname, so the custom domain is reachable around Cloudflare: this lock is what keeps Access in
   front. Use the same mechanism for production later.
2. **Access** (Zero Trust → Access → Applications → Self-hosted). Bypass is set per application, and the application
   with the most specific path wins, so create three:
   - `<staging host>` (the whole host): policy **Allow** for your email, and policy **Service Auth** for a service token
     (Access → Service Auth → Create token; the smoke check sends it). Nothing else, no Bypass here.
   - `<staging host>/api/billing/webhooks/stripe`: one policy, **Bypass** for Everyone. Stripe cannot log in; the route
     checks Stripe's signature itself.
   - `<staging host>/healthz`: one policy, **Bypass** for Everyone (a release probe; it carries only the release id).
3. **Domain.** In Railway, on `ingress` only, add the **custom domain** `<staging host>` (target port 8080). Railway shows a
   CNAME record and a verification TXT record (`_railway-verify...`): create **both** in Cloudflare, the CNAME proxied
   (orange cloud). Without the TXT record Railway answers 404.
4. **TLS.** Railway documents **Full** (not Full strict) for custom domains behind Cloudflare's proxy. Do not change the
   zone's mode: Rules → Configuration Rules → SSL **Full** for hostname `<staging host>` only.
5. **Check.** `curl -i https://<staging host>/` without credentials returns the Access login (a redirect to it), not the
   app. Then check on Railway that only `ingress` has a public domain: `server`, `app`, `www` (until its own hostname) and
   `postgres` have none, no `*.up.railway.app` and no TCP proxy. A domain on any of them reaches the staging app around
   Cloudflare.
6. Point `www` at its own hostname the same way (a custom domain on the `www` service) when the landing page goes live.

## 5. WorkOS and Stripe

- **WorkOS**: create a separate **staging environment** (not the production one). Register the redirect URI
  `https://<staging host>/api/auth/callback` and the sign-out redirects (the landing page and the app origin). The
  server accepts a `sk_test_` key when `APP_ENV=staging`.
- **Stripe**: use **test mode** only. Create the three plans' prices and put their ids in `STRIPE_PRICE_PLAN_*`.
  Add a webhook endpoint `https://<staging host>/api/billing/webhooks/stripe` (its Access application lets it in) for
  `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`,
  `charge.refunded`, `charge.refund.updated` and `customer.subscription.deleted`, and put its signing
  secret in `STRIPE_WEBHOOK_SECRET`. The test endpoint is its own; never reuse production's.

## 6. GitHub

Create the repository environment `staging` (Settings → Environments), with **Deployment branches** limited to `main`
(without it any pushed branch can read the secrets below, and a manual dispatch can deploy any branch), and:

| Kind | Name | Value |
|---|---|---|
| secret | `RAILWAY_TOKEN` | a Railway **project token** for the `staging` environment (Project → Settings → Tokens) |
| secret | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | the Access service token |
| variable | `STAGING_URL` | `https://<staging host>` |

Pushes to `main` skip the deploy until the **repository** variable `STAGING_DEPLOY_ENABLED` (Settings → Secrets and
variables → Actions → Variables, not the environment's) is `true`, so `main` stays green while staging is unprovisioned.
Dispatch **Deploy Staging** from the Actions tab first; a manual run always deploys. Once it passes, set
`STAGING_DEPLOY_ENABLED=true` so every push to `main` deploys. A missing `RAILWAY_TOKEN` fails
the job at its first step; a missing `STAGING_URL` or Access credential fails the smoke check by name. The smoke job
stays red until the origin answers as the commit: `/healthz` 200 and `/api/models` 401 from the app and server running
that release, a real `101` upgrade at `/ws/loro`, and a request without the service token refused by Access.
One service failing leaves the others deployed, so staging can run mixed releases; the next push to `main` repairs it.
Concurrent pushes queue one run, so the latest `main` is what gets deployed, not every push. The ingress and `www` deploys
are not covered by the smoke check: if one fails, the old one keeps serving. The project token's ability to set variables with `--skip-deploys` was not tried here; if
Railway refuses, the first deploy shows it.

## Known limits

- **Uploads above about 100 MB fail on staging.** Cloudflare's proxy caps request bodies at 100 MB on the Free and Pro
  plans, and uploads stream through it to the server (whose own limit is 200 MiB). Not fixed here.
- One server replica, no backup of Postgres, no schema check at readiness (see the hosting page).

## Secrets

Railway disclosed in October 2026 that environment variables may have been exposed. **Rotate any secret that was stored
in Railway before 2026-10-21** (none should exist for this new project; do not reuse keys from an older one). Never
generate a `*.up.railway.app` domain for any service: it would bypass Cloudflare Access entirely.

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
