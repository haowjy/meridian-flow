# Staging deployment constraints

## Start here

- [staging smoke](../smoke-check.sh)
- [deploy workflow](../../../.github/workflows/deploy-staging.yml)
- [public routes](../ingress/Caddyfile)

Use the [runbook](../../../docs/deploy/runbook.md) to set up services and
[deployment contract](../../../docs/deploy/README.md) before retaining data.

- Railway service settings include Dockerfile, draining, volume and the
  migration command. They are not applied by this repository.
- Pushes to `main` deploy only services whose inputs changed since each service's
  live release (`tools/deploy/plan-deploy.mjs`), so staging routinely runs mixed
  releases across unchanged services; `smoke-check.sh` checks each origin against
  its expected release (`SMOKE_APP_RELEASE`, `SMOKE_SERVER_RELEASE`,
  `SMOKE_WWW_RELEASE`). Smoke both the app redirect and Pages HTML with Access
  credentials, and check anonymous requests cannot reach either. Health has a
  deliberate Access exception.
- A build can read files outside its Nx project that Nx does not attribute to it
  (`vite.config.ts` and `nitro.config.ts` import `tools/release/`). `plan-deploy.mjs`
  therefore deploys every service when a changed file belongs to no Nx project,
  unless `NON_DEPLOYED_RE` names it as outside every image.
- A failed deploy must not advance that service's baseline release: `app`,
  `server` and `www` baselines come from live origins, and `ingress` records
  `MERIDIAN_RELEASE` only after `railway up` succeeds, so the next push retries it.
- The app and API must share one origin for WorkOS. Only ingress is public.
  The custom hostname is reachable directly at Railway, so the origin lock
  must fail closed independently of Cloudflare Access. Overwrite the
  client-IP header for the public comment quota and keep the app private so
  callers can't forge it.
- Pre-deploy can reset only [opted-in staging](../../../docs/deploy/runbook.md#3-service-variables).
  Require backup and schema readiness before retaining deployed data.

## Putting the landing page live

Publish and check Pages *before* setting `MERIDIAN_WWW_ORIGIN`: if the public
site redirects to the app, setting the variable on the app loops signed-out
visitors. Register the public origin and the app's fallback `/login` in
WorkOS's sign-out redirects; use the matching environment. Before launch,
fill the legal effective date in [`apps/www/src/features/legal/operator.tsx`](../../../apps/www/src/features/legal/operator.tsx).
To roll back, unset the app's origin variable first.
