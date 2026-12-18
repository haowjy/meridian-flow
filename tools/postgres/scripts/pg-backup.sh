#!/usr/bin/env bash
# Takes a full WAL-G base backup and enforces 7-full-backup retention.
# Runnable by supercronic or by hand (`docker exec` / `fly ssh console`).
set -euo pipefail

# shellcheck source=/usr/local/lib/meridian-pg/env.sh
source /usr/local/lib/meridian-pg/env.sh
ensure_postgres_user "$@"
if ! env_err="$(check_backup_env 2>&1)"; then
  echo "[pg-backup] FAIL: $env_err" >&2
  write_heartbeat backup fail "$env_err"
  exit 1
fi

RETAIN_FULL="${WALG_RETAIN_FULL:-7}"
LOCK_FILE="/tmp/meridian-pg-backup.lock"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[pg-backup] another backup is already running" >&2
  exit 1
fi

log_file="$(mktemp /tmp/pg-backup.XXXXXX.log)"
trap 'rm -f "$log_file"' EXIT

# Retention runs only after a successful push: `&&`, because set -e is off inside
# a function called from an `if`.
run_backup() {
  echo "[pg-backup] pushing base backup from $PGDATA to $WALG_S3_PREFIX" &&
    wal-g backup-push "$PGDATA" &&
    echo "[pg-backup] enforcing retention: FULL $RETAIN_FULL" &&
    wal-g delete retain FULL "$RETAIN_FULL" --confirm
}

if run_backup 2>&1 | tee "$log_file"; then
  write_heartbeat backup ok "backup-push and retain FULL ${RETAIN_FULL} succeeded"
  echo "[pg-backup] complete"
else
  write_heartbeat backup fail "pg-backup failed: $(tail -n 20 "$log_file")"
  echo "[pg-backup] failed" >&2
  exit 1
fi
