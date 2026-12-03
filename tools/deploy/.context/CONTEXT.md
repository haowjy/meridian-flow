# tools/deploy — staging deploy

Every push to `main` deploys to Railway and Cloudflare Pages for staging once the repository variable `STAGING_DEPLOY_ENABLED` is `true` (until then pushes skip it and only a manual dispatch deploys). Production has no pipeline yet. Standing it up
for the first time is [the runbook](../../../docs/deploy/runbook.md); the public contract is
[docs/deploy/README.md](../../../docs/deploy/README.md).

## What runs

`.github/workflows/deploy-staging.yml`, on push to `main` and manual dispatch:

1. One job per Railway service (`server`, `app`, `ingress`) sets `MERIDIAN_RELEASE=<12-character commit>`
   and runs `railway up --ci`. Railway builds its Dockerfile from the uploaded checkout and `--ci` waits
   for the deploy to finish. Postgres is deployed separately when its image changes.
2. In parallel, the www job builds static HTML and assets from the same commit, baking in `STAGING_URL`
   as the app origin and the same `MERIDIAN_RELEASE` in a meta tag. Wrangler uploads only `apps/www/dist/client`
   to the staging Pages project. Deploys don’t cancel each other, so one failure can leave staging on mixed releases.
3. After both deploy jobs pass, `smoke-check.sh` waits for the app (`/healthz` 200, JSON `release`) and server
   (`/api/models` 401, `x-meridian-release` header) to report that commit. It checks for a real `101` at
   `/ws/loro` and checks that the landing page reports that commit and points signup to the staging app.
   In CI, the token must reach the upstream at `/` on both origins (the app’s signed-out redirect and the
   Pages HTML). Without the token both must redirect to the Access login. `/healthz` bypasses Access.

CI is not a gate (`pnpm check` is the local gate; dispatch CI by hand when the full net is wanted).

Which Dockerfile a service builds, its pre-deploy command, draining and volume are Railway service settings, listed
in the runbook; the repository does not apply them. Railway's config-as-code files stop being read on 2026-12-01 and
its replacement is still beta, so settings stay in the dashboard until they change often enough to script.

## The server's schema

The server image carries `/app/migrate.mjs` (built from `packages/database/src/deploy-migrate.ts`) and the
baseline SQL. As Railway's pre-deploy command it applies the baseline to an empty database, does nothing when the
database already has this baseline, and refuses different history unless
[staging opted into a reset](../../../docs/deploy/runbook.md#3-service-variables). There is no backup step and
no schema check at readiness yet; add both before a database holds data worth keeping
([the transition](../../../docs/deploy/README.md#production-postgres-needs-the-pg_bigm-image)).

## Ingress

`ingress/` is a Caddy image giving app and API one origin: `/api/auth/callback` (the app owns the WorkOS callback)
to the app, other `/api/*` and `/ws/*` to the server, everything else to the app. It
answers 403 to a request lacking a matching `X-Meridian-Origin-Auth` header, which a Cloudflare Transform Rule adds,
and 503 naming the variable to every request while `INGRESS_ORIGIN_SECRET` is unset. Railway's edge routes by hostname, so
the custom domain is reachable around Cloudflare and the lock is what keeps Access in front; it fails closed. `apps/app/src/server/ingress-routes.test.ts` keeps its
paths in step with `api-route-ownership.ts`, and the Dockerfiles' Node version in step with `.tool-versions`.
Ingress overwrites `X-Meridian-Client-IP` with Cloudflare's client address for
the public comment quota. The app server must stay private: it trusts that
header only on staging and production, where the origin lock establishes
that the request came through Cloudflare.

## Runtime assumptions

- `@meridian/app` and `@meridian/server` use their own Dockerfiles with the repository root as context.
  `@meridian/www` has no production runtime.
- Migrations run through the provider-agnostic Postgres runner in `@meridian/database/migration-runner`.
- Provider credentials and staging URLs are configuration, not source-code constants.

## Putting the landing page live

`MERIDIAN_WWW_ORIGIN` on `@meridian/app` is the switch: unset, signed-out `/` goes to sign-in and log out to `/login`, so the app can deploy before the page. Why signed-out visitors land on the page is in the KB's [Public Site](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/public-site.md).

1. Set the effective date in `apps/www/src/features/legal/operator.tsx` before production launch. Stripe and
   WorkOS production review read the privacy, terms and support pages.
2. In WorkOS (Redirects → Sign-out redirects), register the landing page in the matching environment:
   the Pages custom domain for staging and `https://www.meridian-flow.com` for production. The apex points
   to www after launch. Register `<app origin>/login` for the fallback while the switch is unset.
   For dev, use `http://localhost:20002` in the main checkout or the worktree's own www port.
3. Deploy `@meridian/www` to its Pages project with the app origin set at build time. Open the Pages custom
   domain and check that it serves the landing page and its links go to that environment's app.
4. Only then set `MERIDIAN_WWW_ORIGIN` on the app to the Pages custom origin and try logging out. If the
   landing hostname still redirects to the app, setting the variable makes signed-out `/` a redirect loop.

To roll the page back, unset `MERIDIAN_WWW_ORIGIN` first.
