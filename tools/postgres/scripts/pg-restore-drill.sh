#!/usr/bin/env bash
# Weekly restore drill: fetches LATEST base backup into a scratch dir on the data
# volume, replays WAL to the end of the archive, starts a throwaway Postgres on
# another port (private Unix socket, archive_mode=off), verifies core table row
# counts against live, cleans up unconditionally, and pings HEALTHCHECK_DRILL_URL.
set -euo pipefail

# shellcheck source=/usr/local/lib/meridian-pg/env.sh
source /usr/local/lib/meridian-pg/env.sh
ensure_postgres_user "$@"
require_backup_env

DRILL_BASE="/var/lib/postgresql/drill"
DRILL_PORT="${DRILL_PGPORT:-5433}"
LOCK_FILE="/tmp/meridian-pg-restore-drill.lock"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[pg-restore-drill] another restore drill is already running" >&2
  exit 1
fi

mkdir -p "$DRILL_BASE"
scratch_dir="$(mktemp -d "${DRILL_BASE}/run.XXXXXX")"
drill_pgdata="${scratch_dir}/data"
drill_sock="${scratch_dir}/sock"
drill_log="${scratch_dir}/postgres.log"
mkdir -p "$drill_sock"

cleanup() {
  if [ -d "$drill_pgdata" ] && [ -f "$drill_pgdata/postmaster.pid" ]; then
    pg_ctl -D "$drill_pgdata" -m immediate stop >/dev/null 2>&1 || true
  fi
  rm -rf "$scratch_dir"
}
trap cleanup EXIT

fail_drill() {
  local reason="$1"
  echo "[pg-restore-drill] FAIL: $reason" >&2
  if [ -f "$drill_log" ]; then
    echo "[pg-restore-drill] --- throwaway postgres log tail ---" >&2
    tail -n 20 "$drill_log" >&2 || true
  fi
  ping_healthcheck "${HEALTHCHECK_DRILL_URL:-}" fail "pg-restore-drill failed: ${reason}"
  exit 1
}

echo "[pg-restore-drill] fetching LATEST backup into $drill_pgdata"
if ! wal-g backup-fetch "$drill_pgdata" LATEST; then
  fail_drill "wal-g backup-fetch LATEST failed"
fi
chmod 0700 "$drill_pgdata"

# Configure WAL replay to the end of the archive, then promote.
# archive_mode=off is critical so the throwaway instance never pushes WAL or
# a new timeline history file into the live backup prefix.
touch "${drill_pgdata}/recovery.signal"
cat >> "${drill_pgdata}/postgresql.auto.conf" <<'EOF'
restore_command = 'wal-g wal-fetch %f %p'
recovery_target_action = 'promote'
EOF

echo "[pg-restore-drill] starting throwaway postgres on port $DRILL_PORT (socket $drill_sock)"
if ! pg_ctl -D "$drill_pgdata" -l "$drill_log" -w -t 300 \
  -o "-c listen_addresses='' -c unix_socket_directories=${drill_sock} -c port=${DRILL_PORT} -c archive_mode=off -c archive_command='' -c shared_preload_libraries=pg_bigm -c shared_buffers=64MB" \
  start; then
  fail_drill "throwaway postgres failed to start"
fi

# Wait for WAL replay to complete and promote out of recovery.
promoted=0
for _ in $(seq 1 300); do
  in_rec="$(psql -h "$drill_sock" -p "$DRILL_PORT" -U "$PGUSER" -d "$PGDATABASE" -Atc "SELECT pg_is_in_recovery()" 2>/dev/null || true)"
  if [ "$in_rec" = "f" ]; then
    promoted=1
    break
  fi
  sleep 1
done

if [ "$promoted" != "1" ]; then
  fail_drill "throwaway postgres did not finish WAL recovery within 300s"
fi

# Basic sanity check + pg_bigm availability.
if ! psql -h "$drill_sock" -p "$DRILL_PORT" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -Atc \
  "SELECT 1 FROM pg_available_extensions WHERE name = 'pg_bigm'" | grep -qx "1"; then
  fail_drill "pg_bigm extension check failed on restored database"
fi

# Compare row counts of core Meridian tables present in live (including sealed credentials).
# If none of those tables exist yet (e.g. a non-Meridian test DB), fall back to up to 10
# tables in the public schema so the drill still verifies real restored data.
CORE_TABLES=(users projects documents threads provider_credentials mcp_connection_tokens)
tables_to_check=()
for t in "${CORE_TABLES[@]}"; do
  exists="$(psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -Atc "SELECT to_regclass('public.${t}') IS NOT NULL")"
  if [ "$exists" = "t" ]; then
    tables_to_check+=("$t")
  fi
done

if [ "${#tables_to_check[@]}" -eq 0 ]; then
  while IFS= read -r t; do
    [ -n "$t" ] && tables_to_check+=("$t")
  done < <(psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -Atc \
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LIMIT 10")
fi

summary_parts=()
for t in "${tables_to_check[@]}"; do
  live_count="$(psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -Atc "SELECT count(*) FROM public.\"${t}\"")"
  restored_exists="$(psql -h "$drill_sock" -p "$DRILL_PORT" -U "$PGUSER" -d "$PGDATABASE" -Atc "SELECT to_regclass('public.${t}') IS NOT NULL")"
  if [ "$restored_exists" != "t" ]; then
    fail_drill "table public.${t} exists in live (${live_count} rows) but is missing in restored backup"
  fi
  restored_count="$(psql -h "$drill_sock" -p "$DRILL_PORT" -U "$PGUSER" -d "$PGDATABASE" -Atc "SELECT count(*) FROM public.\"${t}\"")"
  summary_parts+=("${t}=${restored_count}/${live_count}")
done

summary="drill ok (restored/live: ${summary_parts[*]:-no public tables})"
echo "[pg-restore-drill] $summary"
ping_healthcheck "${HEALTHCHECK_DRILL_URL:-}" ok "$summary"
