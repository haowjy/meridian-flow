#!/usr/bin/env bash
# Takes a full WAL-G base backup and enforces 7-full-backup retention.
# Runnable by supercronic or by hand (`docker exec` / `fly ssh console`).
set -euo pipefail

# shellcheck source=/usr/local/lib/meridian-pg/env.sh
source /usr/local/lib/meridian-pg/env.sh
ensure_postgres_user "$@"
require_backup_env

RETAIN_FULL="${WALG_RETAIN_FULL:-7}"
LOCK_FILE="/tmp/meridian-pg-backup.lock"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[pg-backup] another backup is already running" >&2
  exit 1
fi

log_file="$(mktemp /tmp/pg-backup.XXXXXX.log)"
trap 'rm -f "$log_file"' EXIT

run_backup() {
  echo "[pg-backup] pushing base backup from $PGDATA to $WALG_S3_PREFIX"
  wal-g backup-push "$PGDATA"
  echo "[pg-backup] enforcing retention: FULL $RETAIN_FULL"
  wal-g delete retain FULL "$RETAIN_FULL" --confirm
}

if run_backup > >(tee "$log_file") 2>&1; then
  ping_healthcheck "${HEALTHCHECK_BACKUP_URL:-}" ok "backup-push and retain FULL ${RETAIN_FULL} succeeded"
  echo "[pg-backup] complete"
else
  err_summary="$(tail -n 20 "$log_file")"
  ping_healthcheck "${HEALTHCHECK_BACKUP_URL:-}" fail "pg-backup failed: ${err_summary}"
  echo "[pg-backup] failed" >&2
  exit 1
fi
