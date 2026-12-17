# Deployment constraints

## Start here

- [staging smoke](../smoke-check.sh)
- [deploy workflow](../../../.github/workflows/deploy.yml)
- [public routes](../ingress/Caddyfile)
- [Fly configs](../../../fly/)

Use the [runbook](../../../docs/deploy/runbook.md) to set up Fly.io apps and
[deployment contract](../../../docs/deploy/README.md) before retaining data.

- Fly app settings (`kill_timeout`, `release_command`, mounts, health checks, VM sizes, `.internal`
  upstreams) live in `fly/<env>/<app>.toml`. Only `meridian-flow-ingress[-staging]` gets public
  IPs; `app`, `server`, and `db` stay private on 6PN.
- A push to `main` deploys only the services whose inputs changed, so staging routinely runs mixed
  releases: smoke each origin against its own expected release. Smoke both the app redirect and
  Pages HTML with Access credentials, and check anonymous requests cannot reach either. `/healthz`,
  `/api/billing/webhooks/stripe`, `/mcp`, and `/.well-known/oauth-protected-resource*` have
  deliberate Access exceptions.
- A build can read files outside its workspace project (`vite.config.ts` and `nitro.config.ts`
  import `tools/release/`). `plan-deploy.mjs` therefore deploys every service when a changed file
  belongs to no workspace project, unless `NON_DEPLOYED_RE` names it as outside every image.
  `fly/staging/<service>.toml` triggers only its own service; `fly/production/**` and `db.toml`
  never trigger staging app deploys.
- Images are built once in GitHub Actions, pushed to `registry.fly.io`, and deployed by digest.
  Production promotes staging's verified digest refs via manual dispatch behind the `production`
  GitHub environment gate, never rebuilding from source.
- A failed deploy must not advance that service's baseline release: `app`, `server`, and `www`
  baselines come from live origins, and `ingress` records `MERIDIAN_RELEASE` on its running Fly
  machine config atomically during `fly deploy`.
- The app and API must share one origin for WorkOS. Fly keeps `*.fly.dev` reachable while an app
  has public IPs, so the ingress origin lock (`X-Meridian-Origin-Auth`) must fail closed
  independently of Cloudflare Access. Overwrite `X-Meridian-Client-IP` from `CF-Connecting-IP` for
  the public comment quota and keep the app private so callers can't forge it.
- `server` runs a single machine (`--ha=false`, `API_REPLICA_COUNT=1`, no autostop) with
  `kill_timeout = "20s"` (shutdown deadline is 12 s; Fly defaults to 5 s).
- `db` runs `tools/postgres/Dockerfile` with `pg_data` mounted at `/var/lib/postgresql` and no CMD
  override so `shared_preload_libraries=pg_bigm` and the WAL-G backup scheduler stay active.

## Putting the landing page live

Publish and check Pages *before* setting `MERIDIAN_WWW_ORIGIN`: if the public site redirects to
the app, setting the variable on the app loops signed-out visitors. Register the public origin and
the app's fallback `/login` in WorkOS's sign-out redirects; use the matching environment. To roll
back, unset the app's origin variable first.
