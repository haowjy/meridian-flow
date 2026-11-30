# tools/deploy — staging deploy

Every push to `main` deploys to the Railway `staging` environment once the repository variable `STAGING_DEPLOY_ENABLED` is `true` (until then pushes skip it and only a manual dispatch deploys). Production has no pipeline yet. Standing it up
for the first time is [the runbook](../../../docs/deploy/runbook.md); the public contract is
[docs/deploy/README.md](../../../docs/deploy/README.md).

## What runs

`.github/workflows/deploy-staging.yml`, on push to `main` and manual dispatch:

1. One job per service (`server`, `app`, `www`, `ingress`) sets `MERIDIAN_RELEASE=<12-character commit>` on the
   Railway service and runs `railway up --ci`, so Railway builds the service's Dockerfile from the uploaded checkout.
   `--ci` waits for the deployment's terminal status (Railway CLI 5.77). The jobs do not cancel each other
   (`fail-fast: false`), so one failing service leaves the rest deployed and staging on mixed releases until the next push.
2. `smoke-check.sh` polls the public origin, retrying connection failures until its deadline, until the app
   (`/healthz` 200, JSON `release`) and the server (`/api/models` 401, `x-meridian-release` header) both report that
   commit, then requires a real `101` upgrade at `/ws/loro` (the app answers 404). In CI it requires the Cloudflare
   Access service token and a refused unauthenticated request to `/`. It covers app and server only: a failed
   `ingress` or `www` deploy leaves the old one serving and the check green.

Nothing here is a stub: a missing `RAILWAY_TOKEN`, `SMOKE_URL` or release stops the job with a message naming it.
CI is not a gate (`pnpm check` is the local gate; dispatch CI by hand when the full net is wanted).

Which Dockerfile a service builds, its pre-deploy command, draining and volume are Railway service settings, listed
in the runbook; the repository does not apply them. Railway's config-as-code files stop being read on 2026-12-01 and
its replacement is still beta, so settings stay in the dashboard until they change often enough to script.

## The server's schema

The server image carries `/app/migrate.mjs` (built from `packages/database/src/deploy-migrate.ts`) and the
baseline SQL. As Railway's pre-deploy command it applies the baseline to an empty database, does nothing when the
database already has this baseline, and refuses a different one without touching it. There is no backup step and no
schema check at readiness yet; add both before a database holds data worth keeping
([the transition](../../../docs/deploy/README.md#production-postgres-needs-the-pg_bigm-image)).

## Ingress

`ingress/` is a Caddy image giving app and API one origin: `/api/auth/callback` (the app owns the WorkOS callback)
to the app, other `/api/*` and `/ws/*` to the server, everything else to the app. It
answers 403 to a request lacking a matching `X-Meridian-Origin-Auth` header, which a Cloudflare Transform Rule adds,
and 503 naming the variable to every request while `INGRESS_ORIGIN_SECRET` is unset. Railway's edge routes by hostname, so
the custom domain is reachable around Cloudflare and the lock is what keeps Access in front; it fails closed. `apps/app/src/server/ingress-routes.test.ts` keeps its
paths in step with `api-route-ownership.ts`, and the Dockerfiles' Node version in step with `.tool-versions`.

## Runtime assumptions

- Apps are TypeScript deployables: `@meridian/app`, `@meridian/server`, and `@meridian/www`, each built by its own
  `apps/*/Dockerfile` with the repository root as context.
- Migrations run through the provider-agnostic Postgres runner in `@meridian/database/migration-runner`.
- Provider credentials and staging URLs are configuration, not source-code constants.

## Putting the landing page live

`MERIDIAN_WWW_ORIGIN` on `@meridian/app` is the switch: unset, signed-out `/` goes to sign-in and log out to `/login`, so the app can deploy before the page. Why signed-out visitors land on the page is in the KB's [Public Site](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/public-site.md).

1. Fill the blanks in `apps/www/src/features/legal/operator.tsx` (operator name, support email, governing law, effective date): Stripe and WorkOS production review read the privacy, terms and support pages.
2. Register the sign-out redirects in WorkOS (Redirects → Sign-out redirects): the production and staging landing URLs and the main checkout's `http://localhost:20002`, plus a worktree's own www port when that stack needs real log out. Try log out once afterwards: what WorkOS does with an unregistered URL is unconfirmed.
3. Deploy `@meridian/www`; on staging set `MERIDIAN_APP_ORIGIN` to the staging app.
4. Only then set `MERIDIAN_WWW_ORIGIN`. Open the www address first and check it serves the page: while the apex and www domains still redirect to the app, setting it makes signed-out `/` a redirect loop.

To roll the page back, unset `MERIDIAN_WWW_ORIGIN` first.
