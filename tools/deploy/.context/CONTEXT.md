# Staging deployment constraints

## Start here

- [staging smoke](../smoke-check.sh)
- [deploy workflow](../../../.github/workflows/deploy-staging.yml)
- [public routes](../ingress/Caddyfile)

Use the [runbook](../../../docs/deploy/runbook.md) to set up services and
[deployment contract](../../../docs/deploy/README.md) before retaining data.

- Railway service settings include Dockerfile, draining, volume and the
  migration command. They are not applied by this repository.
- Railway and Pages ship one commit but a partial deploy can leave mixed
  versions. Check the same release on both origins. Smoke both the app
  redirect and Pages HTML with Access credentials, and check anonymous
  requests cannot reach either. Health has a deliberate Access exception.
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
