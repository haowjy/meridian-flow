#!/usr/bin/env bash
# Weekly restore drill: fetches the LATEST base backup into a scratch dir on the data
# volume, replays archived WAL up to a marker written to live WAL at the start of the
# run, starts a throwaway Postgres on another port (private Unix socket,
# archive_mode=off), compares core table row counts and the sealing key check value,
# deletes the scratch dir whatever happens, and writes the drill heartbeat to R2.
set -euo pipefail

# shellcheck source=/usr/local/lib/meridian-pg/env.sh
source /usr/local/lib/meridian-pg/env.sh
ensure_postgres_user "$@"
if ! env_err="$(check_backup_env 2>&1)"; then
  echo "[pg-restore-drill] FAIL: $env_err" >&2
  write_heartbeat drill fail "$env_err"
  exit 1
fi

DRILL_BASE="/var/lib/postgresql/drill"
DRILL_PORT="${DRILL_PGPORT:-5433}"
LOCK_FILE="/tmp/meridian-pg-restore-drill.lock"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[pg-restore-drill] another restore drill is already running" >&2
  exit 1
fi

live_psql() {
  psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -Atc "$1"
}

scratch_dir=""
drill_log=""

fail_drill() {
  local reason="$1"
  echo "[pg-restore-drill] FAIL: $reason" >&2
  if [ -n "$drill_log" ] && [ -f "$drill_log" ]; then
    echo "[pg-restore-drill] --- throwaway postgres log tail ---" >&2
    tail -n 20 "$drill_log" >&2 || true
  fi
  write_heartbeat drill fail "pg-restore-drill failed: ${reason}"
  exit 1
}

# The restore lands on the live volume. Filling it would make live Postgres fail its
# WAL writes (PANIC), and wal-g backup-fetch retries ENOSPC for an hour, refilling the
# disk each time. Keep a fifth of the volume free for live.
db_bytes="$(live_psql "SELECT sum(pg_database_size(oid))::bigint FROM pg_database")"
read -r vol_bytes avail_bytes < <(df -B1 --output=size,avail "$DRILL_BASE" | tail -n 1)
if [ $((avail_bytes - db_bytes)) -lt $((vol_bytes / 5)) ]; then
  fail_drill "not enough free space for a restore copy: databases ${db_bytes} B, free ${avail_bytes} B of ${vol_bytes} B; grow the volume"
fi

scratch_dir="$(mktemp -d "${DRILL_BASE}/run.XXXXXX")"
drill_pgdata="${scratch_dir}/data"
drill_sock="${scratch_dir}/sock"
drill_log="${scratch_dir}/postgres.log"
mkdir -p "$drill_sock"

drill_psql() {
  psql -h "$drill_sock" -p "$DRILL_PORT" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -Atc "$1"
}

cleanup() {
  if [ -f "$drill_pgdata/postmaster.pid" ]; then
    pg_ctl -D "$drill_pgdata" -m immediate stop >/dev/null 2>&1 || true
  fi
  rm -rf "$scratch_dir"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

CORE_TABLES=(users projects documents threads provider_credentials mcp_connection_tokens)
tables_to_check=()
for t in "${CORE_TABLES[@]}"; do
  if [ "$(live_psql "SELECT to_regclass('public.${t}') IS NOT NULL")" = "t" ]; then
    tables_to_check+=("$t")
  fi
done
if [ "${#tables_to_check[@]}" -eq 0 ]; then
  while IFS= read -r t; do
    [ -n "$t" ] && tables_to_check+=("$t")
  done < <(live_psql "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LIMIT 10")
fi
if [ "${#tables_to_check[@]}" -eq 0 ]; then
  fail_drill "live database ${PGDATABASE} has no public tables to compare"
fi

declare -A live_counts
for t in "${tables_to_check[@]}"; do
  live_counts[$t]="$(live_psql "SELECT count(*) FROM public.\"${t}\"")"
done

# Recovery must reach this marker: a gap in the WAL archive then ends recovery before
# the target and fails the drill, instead of promoting early on old data.
target_lsn="$(live_psql "SELECT pg_logical_emit_message(false, 'meridian-restore-drill', now()::text)")"
target_wal="$(live_psql "SELECT pg_walfile_name('${target_lsn}'::pg_lsn)")"
live_psql "SELECT pg_switch_wal()" >/dev/null
archived=0
for _ in $(seq 1 300); do
  if [ "$(live_psql "SELECT coalesce(substr(last_archived_wal, 1, 24) >= '${target_wal}', false) FROM pg_stat_archiver")" = "t" ]; then
    archived=1
    break
  fi
  sleep 1
done
if [ "$archived" != "1" ]; then
  fail_drill "live WAL ${target_wal} was not archived within 300s"
fi

echo "[pg-restore-drill] fetching LATEST backup into $drill_pgdata"
if ! timeout --kill-after=1m "${DRILL_FETCH_TIMEOUT:-2h}" wal-g backup-fetch "$drill_pgdata" LATEST; then
  fail_drill "wal-g backup-fetch LATEST failed"
fi
chmod 0700 "$drill_pgdata"

touch "${drill_pgdata}/recovery.signal"
cat >> "${drill_pgdata}/postgresql.auto.conf" <<EOF
restore_command = 'wal-g wal-fetch %f %p'
recovery_target_lsn = '${target_lsn}'
recovery_target_action = 'promote'
EOF

# archive_mode=off: the throwaway instance must never push WAL or a timeline history
# file into the live backup prefix.
echo "[pg-restore-drill] replaying WAL to ${target_lsn} on throwaway postgres (socket $drill_sock)"
if ! pg_ctl -D "$drill_pgdata" -l "$drill_log" -w -t 300 \
  -o "-c listen_addresses='' -c unix_socket_directories=${drill_sock} -c port=${DRILL_PORT} -c archive_mode=off -c archive_command='' -c shared_preload_libraries=pg_bigm -c shared_buffers=64MB" \
  start; then
  fail_drill "throwaway postgres failed to start"
fi

promoted=0
for _ in $(seq 1 "${DRILL_RECOVERY_TIMEOUT:-3600}"); do
  if ! pg_ctl -D "$drill_pgdata" status >/dev/null 2>&1; then
    fail_drill "throwaway postgres exited during WAL replay (archive missing WAL before ${target_lsn}?)"
  fi
  if [ "$(drill_psql "SELECT pg_is_in_recovery()" 2>/dev/null || true)" = "f" ]; then
    promoted=1
    break
  fi
  sleep 1
done
if [ "$promoted" != "1" ]; then
  fail_drill "throwaway postgres did not reach ${target_lsn} within ${DRILL_RECOVERY_TIMEOUT:-3600}s"
fi

if [ "$(drill_psql "SELECT count(*) FROM pg_available_extensions WHERE name = 'pg_bigm'")" != "1" ]; then
  fail_drill "pg_bigm extension missing on restored database"
fi

# Writes between the counts and the marker can make the numbers differ slightly, so
# only a table that lost all its rows fails the drill.
summary_parts=()
for t in "${tables_to_check[@]}"; do
  if [ "$(drill_psql "SELECT to_regclass('public.${t}') IS NOT NULL")" != "t" ]; then
    fail_drill "table public.${t} exists in live (${live_counts[$t]} rows) but is missing in the restore"
  fi
  restored_count="$(drill_psql "SELECT count(*) FROM public.\"${t}\"")"
  if [ "${live_counts[$t]}" -gt 0 ] && [ "$restored_count" -eq 0 ]; then
    fail_drill "table public.${t} has ${live_counts[$t]} rows in live but none in the restore"
  fi
  summary_parts+=("${t}=${restored_count}/${live_counts[$t]}")
done

# The restore must carry the sealing key check value live holds, or no saved key can be matched
# to it; the key itself never comes onto this machine (the operator proves it: RESTORE.md).
read_key_check() {
  if [ "$("$1" "SELECT to_regclass('public.secrets_sealing_key_check') IS NOT NULL")" = "t" ]; then
    "$1" "SELECT check_value FROM public.secrets_sealing_key_check"
  fi
}
live_key_check="$(read_key_check live_psql)"
if [ -z "$live_key_check" ]; then
  fail_drill "live database has no sealing key check value; start the server against it once to store one"
fi
restored_key_check="$(read_key_check drill_psql)"
if [ -z "$restored_key_check" ]; then
  fail_drill "restored database has no sealing key check value"
fi
if [ "$restored_key_check" != "$live_key_check" ]; then
  fail_drill "restored sealing key check value differs from live"
fi

summary="drill ok at ${target_lsn} (restored/live: ${summary_parts[*]}; sealing key check matches live)"
echo "[pg-restore-drill] $summary"
write_heartbeat drill ok "$summary"
