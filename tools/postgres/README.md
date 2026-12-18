# Meridian Flow Postgres Image

`postgres:19.0` with `pg_bigm` (CJK substring search), WAL-G `v3.0.10` (continuous WAL archiving + base backups), and `supercronic` `v0.2.52` (in-container backup/check/drill scheduler).

## Running it

- **Port:** `5432`
- **Volume mount:** `/var/lib/postgresql` (unchanged Postgres 18+ layout; `PGDATA` defaults to `/var/lib/postgresql/19/docker`).
- **Entrypoint / CMD:** do **not** override `ENTRYPOINT` or `CMD` in Fly config. `meridian-entrypoint.sh` preserves `shared_preload_libraries=pg_bigm`, appends WAL archiving flags on the Postgres command line (so an existing volume's `postgresql.conf` picks them up), supervises `postgres` + `supercronic`, and translates `SIGTERM` (Fly's stop signal) into `SIGINT` (Postgres fast shutdown).
- **Stop timeout:** set `kill_timeout = 120` (seconds) in the DB app's `fly.toml`. Fly's default of 5 seconds can SIGKILL Postgres before its shutdown checkpoint finishes; that is safe (crash recovery on the next boot) but slower to start. A hung `wal-g wal-push` also holds shutdown until the kill.
- **Backups off (dev and CI):** leave `WALG_S3_PREFIX` unset. `meridian-entrypoint.sh` delegates straight to stock `docker-entrypoint.sh` with no archiver and no scheduler.
- **Backups on (staging and production):** set `WALG_S3_PREFIX` and the credentials below. Postgres always starts even if backup credentials or `WALG_S3_PREFIX` are incomplete or wrong: the entrypoint logs the config error clearly, archiving and `pg-archive-check` fail, and the Cloudflare backup-monitor Worker (`tools/backup-monitor/`) alerts on the failed or missing heartbeat.

### Environment variables

| Variable | Required when backups on | Default | Purpose |
|---|---|---|---|
| `POSTGRES_PASSWORD` | yes (first init) | — | Superuser password |
| `POSTGRES_DB` | no | `postgres` (set `meridian`) | Initial database |
| `POSTGRES_USER` | no | `postgres` | Superuser name |
| `APP_ENV` | no | `unknown` | Environment name recorded in heartbeat objects (`staging` or `production`; overridable with `BACKUP_ENV`) |
| `WALG_S3_PREFIX` | yes | unset (backups off) | Backup bucket/prefix, e.g. `s3://meridian-flow-backups-staging/pg` |
| `AWS_ACCESS_KEY_ID` | yes | — | R2/S3 access key ID (dedicated backup token) |
| `AWS_SECRET_ACCESS_KEY` | yes | — | R2/S3 secret access key |
| `AWS_ENDPOINT` | yes for R2 | — | `https://<account-id>.r2.cloudflarestorage.com` |
| `AWS_REGION` | no | `auto` | R2 region |
| `AWS_S3_FORCE_PATH_STYLE` | no | `true` | Path-style S3 addressing for R2/MinIO |
| `AWS_REQUEST_CHECKSUM_CALCULATION` | no | `WHEN_REQUIRED` | Avoids AWS SDK v2 checksum mismatch on R2 multipart |
| `AWS_RESPONSE_CHECKSUM_VALIDATION` | no | `WHEN_REQUIRED` | Avoids AWS SDK v2 checksum mismatch on R2 multipart |

### Heartbeats and alerting

Each scheduled job writes a small JSON object to the backups bucket root at `heartbeats/<job>.json` (`archive`, `backup`, `drill`) on both success and failure using `curl --aws-sigv4` and the same `AWS_*` credentials WAL-G uses:

```json
{"job":"archive","environment":"staging","status":"ok","timestamp":"2026-12-17T19:00:00Z","detail":"..."}
```

A heartbeat write failure logs an error loudly to stderr without changing the job's exit status. The database never talks to an external monitoring service; the [`meridian-flow-backup-monitor`](../backup-monitor/README.md) Cloudflare Worker reads these objects every 5 minutes and emails on failure, staleness, or recovery.

### Scheduled jobs and manual commands

All three commands are on `PATH` and drop to user `postgres` automatically, so they can be run directly via `fly ssh console` or `docker exec`:

| Command | Schedule (UTC) | What it does |
|---|---|---|
| `pg-archive-check` | every 5 min (`*/5 * * * *`) | Checks backup env config, `pg_stat_archiver` for failures since last success, and `pg_wal/archive_status/*.ready` files older than 15 min (idle DB passes); writes `heartbeats/archive.json`. |
| `pg-backup` | daily 03:00 (`0 3 * * *`) | Runs `wal-g backup-push "$PGDATA"` and `wal-g delete retain FULL 7 --confirm`; writes `heartbeats/backup.json`. |
| `pg-restore-drill` | weekly Sun 04:00 (`0 4 * * 0`) | Writes a marker to live WAL and waits for it to archive, fetches `LATEST` into `/var/lib/postgresql/drill/`, replays WAL to the marker on a throwaway Postgres (port 5433, private Unix socket, `archive_mode=off`), compares core table row counts and the sealing key check value with live, deletes the scratch dir whatever happens; writes `heartbeats/drill.json`. Fails when the archive has a gap before the marker, a table that has rows in live is empty in the restore, the restore's sealing key check value is missing or differs from live's (the key never comes onto this machine: [RESTORE.md](RESTORE.md) proves the saved key), or the volume lacks room for a copy plus a fifth of the volume free. |

### Restore runbook

See [RESTORE.md](./RESTORE.md).
