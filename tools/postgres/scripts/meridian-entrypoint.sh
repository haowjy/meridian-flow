#!/usr/bin/env bash
# Entrypoint for Meridian Flow Postgres.
# When WALG_S3_PREFIX is unset, delegates straight to the official postgres entrypoint
# (dev and CI run with backups off and identical behavior).
# When WALG_S3_PREFIX is set, enables WAL archiving on the postgres command line and
# supervises postgres + supercronic with clean SIGTERM/SIGINT -> fast shutdown handling.
set -euo pipefail

# Allow non-server commands (e.g. bash, psql) or backups-off mode to pass straight through.
if [ -z "${WALG_S3_PREFIX:-}" ]; then
  exec docker-entrypoint.sh "$@"
fi

if [ "${1:-}" != "postgres" ] && [ "${1:0:1}" != "-" ]; then
  exec docker-entrypoint.sh "$@"
fi

if [ "${1:0:1}" = "-" ]; then
  set -- postgres "$@"
fi

# shellcheck source=/usr/local/lib/meridian-pg/env.sh
source /usr/local/lib/meridian-pg/env.sh
# Never refuse to start Postgres on bad backup config: archiving and backup checks
# will fail and the backup-monitor Worker will alert, while the database stays up.
if ! check_backup_env; then
  echo "[meridian-pg] ERROR: starting Postgres despite invalid backup config; WAL archiving and backups will fail until fixed" >&2
fi

# Prepare drill scratch parent on the data volume while root, since /var/lib/postgresql
# on a mounted Fly volume is typically owned by root. Nothing runs yet, so any scratch
# copy here is from a drill the last stop killed: delete it before it eats the volume.
if [ "$(id -u)" = "0" ]; then
  rm -rf /var/lib/postgresql/drill
  mkdir -p /var/lib/postgresql/drill
  chown postgres:postgres /var/lib/postgresql/drill
  chmod 0700 /var/lib/postgresql/drill
fi

# Pass archiving settings on the command line so an existing volume's postgresql.conf
# cannot disable them. docker-entrypoint.sh appends archive_mode=off during initdb.
set -- "$@" \
  -c wal_level=replica \
  -c archive_mode=on \
  -c "archive_command=wal-g wal-push %p" \
  -c archive_timeout=300

stopping=0
pg_pid=""
cron_pid=""

shutdown() {
  if [ "$stopping" = "1" ]; then
    return
  fi
  stopping=1
  echo "[meridian-pg] stop signal received; shutting down scheduler and postgres..."
  if [ -n "$cron_pid" ] && kill -0 "$cron_pid" 2>/dev/null; then
    kill -TERM "$cron_pid" 2>/dev/null || true
  fi
  if [ -n "$pg_pid" ] && kill -0 "$pg_pid" 2>/dev/null; then
    # SIGINT = PostgreSQL fast shutdown (checkpoints and disconnects clients cleanly).
    # SIGTERM would be smart shutdown and hang until Fly's kill timeout if clients stay open.
    kill -INT "$pg_pid" 2>/dev/null || true
  fi
}

trap shutdown TERM INT

docker-entrypoint.sh "$@" &
pg_pid=$!

# Wait for the real postgres server (not initdb's Unix-socket-only temp server) to accept connections.
while true; do
  if [ "$stopping" = "1" ]; then
    wait "$pg_pid" 2>/dev/null || true
    exit 0
  fi
  if ! kill -0 "$pg_pid" 2>/dev/null; then
    wait "$pg_pid"
    exit $?
  fi
  if gosu postgres pg_isready -q -h 127.0.0.1 -p "${PGPORT:-5432}" -U "$PGUSER" -d "$PGDATABASE" 2>/dev/null; then
    break
  fi
  sleep 1
done

echo "[meridian-pg] postgres ready; starting backup scheduler"
if [ "$(id -u)" = "0" ]; then
  gosu postgres supercronic /etc/meridian/crontab &
else
  supercronic /etc/meridian/crontab &
fi
cron_pid=$!

set +e
wait -n "$pg_pid" "$cron_pid"
exit_code=$?
set -e

if [ "$stopping" = "1" ]; then
  wait "$cron_pid" 2>/dev/null || true
  wait "$pg_pid" 2>/dev/null || true
  exit 0
fi

if ! kill -0 "$pg_pid" 2>/dev/null; then
  echo "[meridian-pg] postgres exited unexpectedly (status $exit_code); stopping scheduler" >&2
  kill -TERM "$cron_pid" 2>/dev/null || true
  wait "$cron_pid" 2>/dev/null || true
  exit "${exit_code:-1}"
fi

echo "[meridian-pg] scheduler exited unexpectedly (status $exit_code); stopping postgres" >&2
kill -INT "$pg_pid" 2>/dev/null || true
wait "$pg_pid" 2>/dev/null || true
exit "${exit_code:-1}"
