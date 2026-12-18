# Deployment constraints

## Start here

- [staging smoke](../smoke-check.sh)
- [deploy workflow](../../../.github/workflows/deploy.yml)
- [public routes](../../../apps/app/Caddyfile)
- [Fly configs](../../../fly/)

Use the [runbook](../../../docs/deploy/runbook.md) to set up Fly.io apps and
[deployment contract](../../../docs/deploy/README.md) before retaining data.

- Three Fly apps per environment (`app`, `server`, `db`), each environment on its own private
  network so staging cannot reach production's database. Only `app` gets public IPs; `server`
  gets only a private Flycast IPv6 (deployed with `--no-public-ips`, `force_https = false` because
  Flycast is HTTP-only including WebSockets); `db` has no IPs and stays on `.internal` so Postgres
  `LISTEN` uses plain TCP and never auto-stops.
- Caddy runs inside the `app` machine as its entry so there is no separate ingress app to deploy or
  pay for. Node binds localhost only so callers cannot bypass Caddy; Caddy proxies server paths and
  Node SSR calls `MERIDIAN_API_ORIGIN`, both pointing at the server's `.flycast` address so Fly's
  proxy wakes an auto-stopped staging server.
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
  Production promotes staging's verified refs via manual dispatch behind the `production` GitHub
  environment gate, never rebuilding `server` or `app` from source (and verifies the live release
  ids match).
- A failed deploy must not advance that service's baseline release: `app`, `server`, and `www`
  baselines are read from live origins.
- The app and API must share one origin for WorkOS. Fly keeps `*.fly.dev` reachable while an app
  has public IPs, so Caddy's origin lock (`X-Meridian-Origin-Auth`) must fail closed independently
  of Cloudflare Access. Overwrite `X-Meridian-Client-IP` from `CF-Connecting-IP` for the public
  comment quota.
- `server` runs a single machine (`--ha=false`, `API_REPLICA_COUNT=1`) because live rooms are
  in-memory; its kill timeout must stay above its graceful shutdown deadline so in-flight turns
  drain cleanly.
- `db` runs `tools/postgres/Dockerfile` with no CMD or entrypoint override so `pg_bigm` and the
  WAL-G backup scheduler stay active, uses `SIGINT` (Postgres fast shutdown; `SIGTERM` waits for
  pooled connections and hits the kill timeout), and keeps a long kill timeout so a shutdown
  checkpoint or hung `wal-push` finishes before `SIGKILL`. Keep `db.toml` self-contained so it can
  be deleted cleanly if Postgres moves to a managed host.
- Postgres must always start even when backup credentials or `WALG_S3_PREFIX` are incomplete or
  wrong: a typo in `fly secrets set` must never crash-loop the database. The database talks only to
  R2 (no external healthcheck vendor or extra egress credentials); each backup job writes
  `heartbeats/<job>.json` to its backups bucket, and the `meridian-flow-backup-monitor` Cloudflare
  Worker (`tools/backup-monitor/`) checks those heartbeats every 5 minutes and emails on state
  changes via Cloudflare Email Routing.
- Pre-deploy never resets a deployed database; a history mismatch fails the deploy.
  Require backup and schema readiness before retaining deployed data.

## Putting the landing page live

Publish and check Pages *before* setting `MERIDIAN_WWW_ORIGIN`: if the public site redirects to
the app, setting the variable on the app loops signed-out visitors. Register the public origin and
the app's fallback `/login` in WorkOS's sign-out redirects; use the matching environment. To roll
back, unset the app's origin variable first.
