# Postgres Restore Runbook (Fly.io)

Operator procedure to restore a Meridian Flow Postgres database (`meridian-flow-db` or `meridian-flow-db-staging`) from WAL-G backups in Cloudflare R2 onto a fresh Fly volume/machine, verify it, and point the server at it.

Replace `<DB_APP>`, `<SERVER_APP>`, `<REGION>` (`iad`), and `<VOLUME_NAME>` with the target environment (`meridian-flow-db` / `meridian-flow-server`, or the `-staging` equivalents). `<VOLUME_NAME>` is the `source` under `[mounts]` in the DB app's `fly.toml`: the restored volume takes the same name so later deploys keep it attached.

---

## 1. Stop writes (scale server to 0)

```bash
fly scale count 0 -a <SERVER_APP>
```

---

## 2. Inspect available backups (optional)

From the current DB machine (if still reachable) or any machine with the backup env vars:

```bash
fly ssh console -a <DB_APP> -C "wal-g backup-list --detail --pretty"
```

Note the backup name (or use `LATEST`). For point-in-time recovery (PITR), note the target UTC timestamp in RFC3339 / Postgres format, e.g. `2026-12-17 18:30:00+00`.

---

## 3. Provision a fresh volume and temporary restore machine

Create a new empty volume in the same region, at least as large as the old one (`fly volumes list -a <DB_APP>` shows its size), and note its ID:

```bash
fly volumes create <VOLUME_NAME> -a <DB_APP> --region <REGION> --size 10 --yes
fly volumes list -a <DB_APP>   # the new volume is the unattached one just created
VOL_ID=<new volume ID>
```

Start a one-off restore machine using the same image and secrets as `<DB_APP>`, mounted on the new volume, with the entrypoint overridden to sleep so Postgres does not initialize an empty cluster:

```bash
IMAGE="$(fly status -a <DB_APP> --json | jq -r '.Machines[0].config.image')"

fly machine run "$IMAGE" \
  -a <DB_APP> \
  --region <REGION> \
  --vm-size shared-cpu-2x \
  --vm-memory 2048 \
  --volume "${VOL_ID}:/var/lib/postgresql" \
  --entrypoint "/bin/sleep" \
  -- infinity
```

`fly machine run` does not apply the `[env]` section of `fly.toml`. If `AWS_ENDPOINT` or `POSTGRES_DB` live there rather than in secrets, export them in the shell in step 4 before running `wal-g` or `psql`.

Note the new machine ID (`<RESTORE_MACHINE_ID>`).

---

## 4. Fetch backup and configure recovery

Shell into the restore machine:

```bash
fly ssh console -a <DB_APP> --machine <RESTORE_MACHINE_ID>
```

Inside the machine:

```bash
source /usr/local/lib/meridian-pg/env.sh

mkdir -p "$PGDATA" /var/lib/postgresql/drill
chown -R postgres:postgres /var/lib/postgresql/19 /var/lib/postgresql/drill
chmod 0700 "$PGDATA" /var/lib/postgresql/drill

# Clear any partial data, then fetch the base backup (use LATEST or a specific backup name).
rm -rf "${PGDATA:?}"/*
gosu postgres wal-g backup-fetch "$PGDATA" LATEST
chmod 0700 "$PGDATA"
```

### Option A: Restore to latest (end of WAL archive)

```bash
gosu postgres touch "${PGDATA}/recovery.signal"
cat >> "${PGDATA}/postgresql.auto.conf" <<'EOF'
restore_command = 'wal-g wal-fetch %f %p'
recovery_target_action = 'promote'
EOF
chown postgres:postgres "${PGDATA}/postgresql.auto.conf"
```

### Option B: Restore to a specific point in time (PITR)

Set `TARGET_TIME` to the exact UTC timestamp to recover to:

```bash
TARGET_TIME="2026-12-17 18:30:00+00"

gosu postgres touch "${PGDATA}/recovery.signal"
cat >> "${PGDATA}/postgresql.auto.conf" <<EOF
restore_command = 'wal-g wal-fetch %f %p'
recovery_target_time = '${TARGET_TIME}'
recovery_target_inclusive = true
recovery_target_action = 'promote'
EOF
chown postgres:postgres "${PGDATA}/postgresql.auto.conf"
```

A target later than the last archived WAL stops Postgres in step 5 with `FATAL: recovery ended before configured recovery target was reached` in `/tmp/restore-pg.log`: pick an earlier time, or use Option A.

---

## 5. Run WAL replay and verify before cutover

Start Postgres **with `archive_mode=off`** first so recovery replays WAL and promotes without writing anything to the live R2 backup prefix until you have verified the data:

```bash
gosu postgres pg_ctl -D "$PGDATA" -l /tmp/restore-pg.log -w -t 600 \
  -o "-c listen_addresses='' -c archive_mode=off -c archive_command='' -c shared_preload_libraries=pg_bigm" \
  start

# Wait for recovery to complete and promote. If it loops for long, read the log: tail /tmp/restore-pg.log
until [ "$(gosu postgres psql -h /var/run/postgresql -U "$PGUSER" -d "$PGDATABASE" -Atc 'SELECT pg_is_in_recovery()')" = "f" ]; do
  sleep 2
done
```

Verify row counts, latest writes, and extensions:

```bash
gosu postgres psql -h /var/run/postgresql -U "$PGUSER" -d "$PGDATABASE" -c "
  SELECT 'users' AS tbl, count(*) FROM users
  UNION ALL SELECT 'projects', count(*) FROM projects
  UNION ALL SELECT 'documents', count(*) FROM documents
  UNION ALL SELECT 'threads', count(*) FROM threads
  UNION ALL SELECT 'provider_credentials', count(*) FROM provider_credentials
  UNION ALL SELECT 'mcp_connection_tokens', count(*) FROM mcp_connection_tokens;
"
gosu postgres psql -h /var/run/postgresql -U "$PGUSER" -d "$PGDATABASE" -c "SHOW shared_preload_libraries;"
```

Clean up the temporary recovery lines from `postgresql.auto.conf` (Postgres already removed `recovery.signal` on promotion) and stop Postgres cleanly:

```bash
sed -i '/^restore_command =/d;/^recovery_target/d' "${PGDATA}/postgresql.auto.conf"
gosu postgres pg_ctl -D "$PGDATA" -m fast stop
exit
```

---

## 6. Cut over and resume traffic

1. Note the old DB machine's ID (`<OLD_MACHINE_ID>`), then destroy the temporary restore machine (the restored volume stays):
   ```bash
   fly machine list -a <DB_APP>
   fly machine destroy <RESTORE_MACHINE_ID> -a <DB_APP> --force
   ```
2. Stop the old machine and clone it onto the restored volume while it still exists. The clone keeps its config, entrypoint and CMD, so archiving and supercronic start normally:
   ```bash
   fly machine stop <OLD_MACHINE_ID> -a <DB_APP>
   fly machine clone <OLD_MACHINE_ID> -a <DB_APP> --attach-volume "${VOL_ID}:/var/lib/postgresql"
   fly logs -a <DB_APP> --no-tail | tail -20   # expect "postgres ready; starting backup scheduler"
   ```
3. Destroy the old machine. Keep its volume for 24 hours in case you need to compare, then delete it, so a later deploy or scale cannot attach the old data by name:
   ```bash
   fly machine destroy <OLD_MACHINE_ID> -a <DB_APP> --force
   fly volumes list -a <DB_APP>
   # after 24h: fly volumes destroy <OLD_VOL_ID> -a <DB_APP>
   ```
4. Prove the saved `SECRETS_SEALING_KEY` (the password-manager copy) belongs to the restored
   database before any server starts on it. From a checkout of the repository:
   ```bash
   fly proxy 15432:5432 -a <DB_APP>                    # in another terminal
   read -rs SAVED_KEY                                  # paste the saved key
   SECRETS_SEALING_KEY="$SAVED_KEY" \
     DATABASE_URL="postgresql://postgres:<POSTGRES_PASSWORD>@localhost:15432/<POSTGRES_DB>" \
     pnpm sealing-key:check
   unset SAVED_KEY
   ```
   `match` means writers' saved API keys and MCP tokens will open. On `mismatch`, find the key
   this database was sealed with before scaling up: the server refuses to start with any other
   key (`SECRETS_SEALING_KEY does not belong to this database`). If the server app's Fly secret
   is not the saved key, set it now (`fly secrets set SECRETS_SEALING_KEY=... -a <SERVER_APP> --stage`).
5. Take a fresh base backup on the new timeline right away and verify archiving health:
   ```bash
   fly ssh console -a <DB_APP> -C "pg-backup"
   fly ssh console -a <DB_APP> -C "pg-archive-check"
   ```
6. Scale the server back up and check `/healthz`:
   ```bash
   fly scale count 1 -a <SERVER_APP>
   fly logs -a <SERVER_APP> --no-tail
   ```

---

## Coarser fallback: Fly volume snapshots (daily, no point-in-time)

Fly takes automatic daily snapshots of the Postgres volume (retained 5 days). They are block-level snapshots without WAL point-in-time recovery, useful if R2 or WAL-G is unavailable or you only need yesterday's whole volume.

```bash
# 1. Stop writes
fly scale count 0 -a <SERVER_APP>

# 2. List snapshots for the current volume
fly volumes list -a <DB_APP>
fly volumes snapshots list <OLD_VOL_ID> -a <DB_APP>

# 3. Create a new volume from a snapshot
fly volumes create <VOLUME_NAME> -a <DB_APP> \
  --region <REGION> \
  --snapshot-id <SNAPSHOT_ID> --yes

# 4. Cut over to the new volume as in step 6 (VOL_ID = the new volume ID),
#    prove the saved key and push a fresh base backup as in steps 6.4-6.5, then scale server back to 1.
```
