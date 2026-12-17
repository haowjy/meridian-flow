# Stand up staging on Railway and Cloudflare Pages

For the owner, once. Afterwards every push to `main` deploys by itself
([`deploy-staging.yml`](../../.github/workflows/deploy-staging.yml)). The target shape is in the KB's
[hosting page](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/architecture/hosting.md); this is
the staging slice of it: four Railway services, a static landing site on Cloudflare Pages, and uploaded files in a
Cloudflare R2 bucket. Access protects both hostnames.

```text
browser ─▶ Cloudflare (Access, adds X-Meridian-Origin-Auth) ─▶ ingress (Caddy) ─┬─▶ app      /, /api/auth/callback
                                                                                ├─▶ server   /api/*, /ws/*
                                                postgres (private) ◀─ server
browser ─▶ Cloudflare (Access) ─▶ Pages (www)
browser, model providers ─▶ R2 bucket (signed links the server issues)
```

Production does not exist yet: no workflow deploys to it, and nothing here promotes a staging build.
Only Railway’s `ingress` gets a public domain. The landing hostname is a Pages custom domain (step 4).

## 1. Railway project

1. Create a project with an environment named `staging`. Connect nothing to GitHub except `postgres` (step 3).
2. Create the services `server`, `app`, `ingress` as **empty services** (the workflow uploads their code) and `postgres`.
   The workflow addresses them by these names.
3. For `server`, `app`, `ingress`, set the service variable `RAILWAY_DOCKERFILE_PATH`:

   | Service | `RAILWAY_DOCKERFILE_PATH` |
   |---|---|
   | `server` | `apps/server/Dockerfile` |
   | `app` | `apps/app/Dockerfile` |
   | `ingress` | `tools/deploy/ingress/Dockerfile` |

4. `server` only, in its settings: **Pre-deploy command** `node /app/migrate.mjs`, and **draining seconds** 30
   (Railway's default is 0). The pre-deploy command applies the schema baseline with the service's `DATABASE_URL`
   before the new server starts; the deploy stops if it fails. Without it the server boots against an empty
   database. `server` has no volume: uploaded files live in R2 (step 4a).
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
| | `OBJECT_STORE_PROVIDER` | `s3` |
| | `S3_ENDPOINT` | `https://<account id>.r2.cloudflarestorage.com` |
| | `S3_BUCKET` | the environment's bucket (step 4a) |
| | `S3_REGION` | `auto` |
| | `S3_ACCESS_KEY`, `S3_SECRET_KEY` | the bucket's API token (step 4a): its id, and the SHA-256 hex of its value |
| | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PLAN_STANDARD` | Stripe **test mode** (step 5) |
| | `FLOW_DEEPINFRA_API_KEY` | **required**: DeepInfra serves the default model `deepseek-flash`, and the production server **refuses to start** without the default model's host key (no mock fallback) |
| | `FLOW_DEEPSEEK_API_KEY` (and any other `FLOW_*_API_KEY`) | other model provider keys; optional `LIVE_TEST_MODEL=deepseek-flash` sends every call to that model |
| | `FLOW_TINYFISH_API_KEY`, `FLOW_PARALLEL_API_KEY`, `FLOW_EXA_API_KEY` | web search & fetch fallback keys (`FLOW_DEEPSEEK_API_KEY` also enables DeepSeek search); optional `FLOW_WEB_SEARCH_PROVIDERS` and `FLOW_WEB_FETCH_FALLBACKS` override provider order |
| `app` | `APP_ENV` | `staging` |
| | `PORT` | `3000` |
| | `MERIDIAN_API_ORIGIN` | `http://server.railway.internal:4000` |
| | `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD`, `WORKOS_REDIRECT_URI` | same values as `server` |
| | `MERIDIAN_WWW_ORIGIN` | leave unset until the landing page is live ([order](../../tools/deploy/.context/CONTEXT.md#putting-the-landing-page-live)) |
| | `OBJECT_STORE_PROVIDER`, `S3_ENDPOINT`, `S3_REGION` | same values as `server`: the page's `img-src` lists the bucket's origin from them ([why](README.md#object-store-variables-on-the-app-service-too)); no keys |
| `ingress` | `PORT` | `8080` |
| | `APP_UPSTREAM` | `app.railway.internal:3000` |
| | `SERVER_UPSTREAM` | `server.railway.internal:4000` |
| | `INGRESS_ORIGIN_SECRET` | **required**: `openssl rand -base64 32` (step 4). While it is unset, every request gets a 503 naming it |

Deployments never wipe a database automatically. Before the one-time baseline freeze
(`pnpm db:freeze`), staging's pre-deploy migration fails with a history mismatch whenever
`main` regenerates `0000_baseline.sql`. While staging is still pre-freeze and disposable, a
person resets it explicitly: connect to staging Postgres (e.g. `railway connect postgres` or
`psql "$DATABASE_URL"`), run
`DROP SCHEMA public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;`,
then redeploy `server` (uploaded files in the bucket for wiped rows stay as orphans,
and testers should clear staging browser storage before reopening it). Once `pnpm db:freeze`
lands on `main`, merged migrations are append-only and staging keeps its data across deploys.

The staging workflow runs one deploy at a time; do not overlap it with a manual
server deploy.

The workflow sets `MERIDIAN_RELEASE` on each Railway service it deploys: for `server` and `app` it is baked into the
bundle before `railway up` and reported by the live service; for `ingress` it is recorded after `railway up` succeeds.

## 4. Cloudflare

`<staging host>` is a hostname on your Cloudflare zone, e.g. `staging.meridian-flow.com`. Order matters: the host is public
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
   app. Then check on Railway that only `ingress` has a public domain: `server`, `app` and `postgres` have none,
   no `*.up.railway.app` and no TCP proxy. A domain on any of them reaches staging around Cloudflare.

### Landing site (Pages)

Use a second hostname, `<staging www host>` (e.g. `www-staging.meridian-flow.com` for
`staging.meridian-flow.com`), on the Cloudflare zone. Do not point it at Railway.

1. Create a [Direct Upload Pages project](https://developers.cloudflare.com/pages/get-started/direct-upload/#create-your-project)
   for staging, with production branch `main`. “Production branch” here means the branch that updates *this Pages
   project's custom domain*, not Meridian Flow production. Don't connect Git. For the first upload, use a directory
   containing only a placeholder `index.html` (for example, `<h1>Coming soon</h1>`). Leave automatic deploys disabled
   and don't dispatch the workflow yet. Give production its own Pages project later.
2. Add `<staging www host>` under **Custom domains** and follow the DNS instructions. Don't enable Access on this
   hostname yet: [Cloudflare Pages cannot attach a domain with Access already on](https://developers.cloudflare.com/pages/platform/known-issues/#custom-domains).
   Certificate validation must reach `http://<staging www host>/.well-known/acme-challenge/*` without a Worker or Access
   blocking it. Wait for Pages to mark the domain active and confirm it serves only the placeholder over HTTPS.
3. Create a **Self-hosted** Access application for `<staging www host>` with the same **Allow** and **Service Auth**
   policies as for `<staging host>`, with no bypass paths. Protect the default `<project>.pages.dev` and
   `*.<project>.pages.dev` hostnames using [Pages’ Access steps](https://developers.cloudflare.com/pages/platform/known-issues/#enable-access-on-your-pagesdev-domain).
   The Pages “Enable access policy” toggle alone gates previews, not the default hostname.
4. From a client without credentials, request `/` on the custom domain, the default Pages hostname, and a deployment URL.
   Each must redirect to the Access login (`302` to `https://<team>.cloudflareaccess.com/cdn-cgi/access/login/…`),
   not serve the placeholder. Only after all three checks pass, let the workflow in step 6 upload the real site.
   Leave `MERIDIAN_WWW_ORIGIN` unset until smoke passes, then follow
   [Putting the landing page live](../../tools/deploy/.context/CONTEXT.md#putting-the-landing-page-live).

### 4a. R2 bucket for uploaded files

One bucket per environment (`meridian-flow-staging`, `meridian-flow-production`), each with its own token, so a
leaked staging key can't touch production files. The browser uploads straight to the bucket by signed PUT, and model
providers fetch images from it by signed GET, so file bytes don't pass through Railway.

1. **Bucket:** R2 → Create bucket, location hint Eastern North America, Standard storage. With the `cf` CLI:
   `cf r2 buckets create --name <bucket> --location-hint enam`.
2. **Token:** an API token with **Workers R2 Storage Bucket Item Read** and **Write**, on this bucket only. The S3 access
   key is the token's id; the S3 secret is the SHA-256 hex digest of the token's value (R2 shows both when the token is
   made in its dashboard under *Manage API tokens*).
3. **CORS:** allow `PUT`, `GET` and `HEAD` from `https://<staging host>` with header `Content-Type`, expose `ETag`, max age
   3600. Without it every browser upload fails with no response the page can read: R2 sends no CORS headers on a refusal.
4. **Check** before pointing the server at it, from a checkout:
   `S3_ENDPOINT=… S3_BUCKET=… S3_REGION=auto S3_ACCESS_KEY=… S3_SECRET_KEY=… PROBE_ORIGIN=https://<staging host> pnpm test:probes direct-put`.
   It signs, uploads, copies and expires objects with the real token and checks the bucket's own CORS rule.

Switching an environment from `local` to `s3` leaves the files already on its volume behind: their rows point at
objects the bucket doesn't have. Staging data is disposable; production starts on R2.

## 5. WorkOS and Stripe

- **WorkOS**: create a separate **staging environment** (not the production one). Register the redirect URI
  `https://<staging host>/api/auth/callback` and sign-out redirects for `https://<staging www host>` and `https://<staging host>/login`
  (the fallback before the landing site goes live). The server accepts a `sk_test_` key when `APP_ENV=staging`.
- **Stripe**: use **test mode** only. Follow the [Stripe webhook setup](README.md#stripe-webhook)
  to bind the test-mode Prices, create the staging endpoint and choose its event list and API version.
  The staging endpoint has its own signing secret; never reuse production's.

## 6. GitHub

Create the repository environment `staging` (Settings → Environments), with **Deployment branches** limited to `main`
(without it any pushed branch can read the secrets below, and a manual dispatch can deploy any branch), and:

| Kind | Name | Value |
|---|---|---|
| secret | `RAILWAY_TOKEN` | a Railway **project token** for the `staging` environment (Project → Settings → Tokens) |
| secret | `CLOUDFLARE_API_TOKEN` | [API token scoped to the Cloudflare account](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/#generate-an-api-token), with **Account → Cloudflare Pages → Edit** |
| secret | `CLOUDFLARE_ACCOUNT_ID` | account ID in the Cloudflare zone Overview |
| secret | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | the Access service token |
| variable | `STAGING_URL` | `https://<staging host>` (no trailing slash; also passed to the landing build as `MERIDIAN_APP_ORIGIN`) |
| variable | `STAGING_WWW_URL` | `https://<staging www host>` (the Pages custom domain, not a preview URL) |
| variable | `STAGING_PAGES_PROJECT` | the name of the staging Pages project |

Pushes to `main` skip the deploy until the **repository** variable `STAGING_DEPLOY_ENABLED` (Settings → Secrets and
variables → Actions → Variables, not the environment's) is `true`, so `main` stays green while staging is unprovisioned.
Docs-only pushes (`**/*.md` and `**/.context/**`) are skipped at workflow trigger via `paths-ignore`.
After verifying the Cloudflare Access gates in step 4, dispatch **Deploy Staging** from the Actions tab on `main` (manual dispatch deploys all four services).
Once it passes, set `STAGING_DEPLOY_ENABLED=true` so pushes to `main` deploy automatically. A `plan` job runs first (`tools/deploy/plan-deploy.mjs`), reads each service's currently running release (`app`, `server` and `www` from the live staging origins; `ingress` from its Railway `MERIDIAN_RELEASE` variable), and selects only the services whose deployed inputs changed since that release (workspace-graph affected with docs, tests and tooling no image reads filtered out, and every service when a changed file belongs to no workspace project; `tools/deploy/ingress/**` for `ingress`). When no service changed, CI, deploy and smoke are skipped. Otherwise, the workflow runs full CI (`ci.yml` via `workflow_call`) and deploys only if it passes; then the smoke job waits for `/healthz`, `/api/models` and the Pages custom domain to report each service's expected release, requires a real `101` upgrade at `/ws/loro`, checks the landing signup form points at the staging app, verifies `/` with the Access service token, and checks anonymous requests redirect to the Access login.

One deploy failing leaves that service on its previous release while the others finish; because `plan` diffs from each service's live release, the next push to `main` retries the failed service.
Concurrent pushes queue one run, so the latest `main` is what gets deployed, not every push.

## Known limits

- **File uploads are capped at 100 MB (100,000,000 bytes).** A signed PUT goes straight to R2, which took 150 MiB
  in one PUT and copied it in one request (measured 2026-12-10), so R2 isn't what holds the cap. A folder or vault import
  still posts its files through the Cloudflare proxy, which caps
  [Free and Pro request bodies at 100 MB](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/),
  and the server reads whole files for PDF and EPUB text and `.docx` import.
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
≈ $9, `app` 0.4 GB / 0.1 vCPU ≈ $6, `postgres` 0.5 GB / 0.1 vCPU ≈ $7, `ingress` ≈ $1–2, and the database volume
under $1: about **$23–25 a month on Hobby**, including the usage credit. R2 is free up to 10 GB-month of storage,
1 million writes and 10 million reads a month, with no egress charge
([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). Static www files fit on the
[Cloudflare Pages Free plan](https://developers.cloudflare.com/pages/platform/limits/); there is no Railway charge
for www. Check the first week’s bill on Railway’s usage page.

Also unknown: Railway disclosed in October 2026 that customer environment variables may have been exposed, and some
networks block its addresses ([#1226](https://github.com/haowjy/meridian-flow/issues/1226)). Staging holds test-mode and
staging-environment keys only, so a leak costs little here.
