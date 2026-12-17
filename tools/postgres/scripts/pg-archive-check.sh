#!/usr/bin/env bash
# Checks WAL archiving health from pg_stat_archiver and pg_wal/archive_status.
# Fails if archiving is off, failed since its last success, or has unarchived WAL
# older than ARCHIVE_STALE_SECONDS (default 900s / 15 min). An idle DB passes.
set -euo pipefail

# shellcheck source=/usr/local/lib/meridian-pg/env.sh
source /usr/local/lib/meridian-pg/env.sh
ensure_postgres_user "$@"

STALE_SECONDS="${ARCHIVE_STALE_SECONDS:-900}"

reasons=()
env_err=""
if ! env_err="$(check_backup_env 2>&1)"; then
  reasons+=("${env_err#\[meridian-pg\] }")
fi

query_out=""
if ! query_out="$(psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -At -F '|' -c "
  SELECT
    current_setting('archive_mode'),
    COALESCE(last_failed_time IS NOT NULL AND (last_archived_time IS NULL OR last_failed_time > last_archived_time), false),
    COALESCE(last_failed_wal, ''),
    COALESCE(last_failed_time::text, ''),
    COALESCE(last_archived_wal, ''),
    COALESCE(last_archived_time::text, ''),
    COALESCE((
      SELECT count(*)
      FROM pg_ls_dir('pg_wal/archive_status') AS f
      WHERE f LIKE '%.ready'
        AND extract(epoch FROM (now() - (pg_stat_file('pg_wal/archive_status/' || f, true)).modification)) > ${STALE_SECONDS}
    ), 0)
  FROM pg_stat_archiver;
" 2>&1)"; then
  msg="pg-archive-check failed to query postgres: ${query_out}"
  echo "[pg-archive-check] $msg" >&2
  write_heartbeat archive fail "$msg"
  exit 1
fi

IFS='|' read -r archive_mode has_recent_failure last_failed_wal last_failed_time last_archived_wal last_archived_time stale_ready_count <<< "$query_out"

if [ "$archive_mode" != "on" ] && [ "$archive_mode" != "always" ]; then
  reasons+=("archive_mode=${archive_mode}")
fi
if [ "$has_recent_failure" = "t" ]; then
  reasons+=("last archive failed (wal=${last_failed_wal} at ${last_failed_time}, last_archived=${last_archived_wal:-none} at ${last_archived_time:-never})")
fi
if [ "${stale_ready_count:-0}" -gt 0 ]; then
  reasons+=("${stale_ready_count} unarchived WAL file(s) older than ${STALE_SECONDS}s")
fi

if [ "${#reasons[@]}" -gt 0 ]; then
  msg="archive unhealthy: $(join_semicolon "${reasons[@]}")"
  echo "[pg-archive-check] FAIL: $msg" >&2
  write_heartbeat archive fail "$msg"
  exit 1
fi

msg="archive ok (last_archived=${last_archived_wal:-none} at ${last_archived_time:-idle}, stale_ready=0)"
echo "[pg-archive-check] $msg"
write_heartbeat archive ok "$msg"
