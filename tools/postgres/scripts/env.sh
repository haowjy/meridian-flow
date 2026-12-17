#!/usr/bin/env bash
# Shared environment defaults and helpers for Meridian Postgres backup scripts.

export PGDATA="${PGDATA:-/var/lib/postgresql/19/docker}"
export PGHOST="${PGHOST:-/var/run/postgresql}"
export PGUSER="${PGUSER:-${POSTGRES_USER:-postgres}}"
export PGDATABASE="${PGDATABASE:-${POSTGRES_DB:-$PGUSER}}"

# R2-compatible defaults for WAL-G's AWS SDK v2 client.
# Default SDK v2 request/response checksums break R2 multipart uploads.
export AWS_REGION="${AWS_REGION:-auto}"
export AWS_S3_FORCE_PATH_STYLE="${AWS_S3_FORCE_PATH_STYLE:-true}"
export AWS_REQUEST_CHECKSUM_CALCULATION="${AWS_REQUEST_CHECKSUM_CALCULATION:-WHEN_REQUIRED}"
export AWS_RESPONSE_CHECKSUM_VALIDATION="${AWS_RESPONSE_CHECKSUM_VALIDATION:-WHEN_REQUIRED}"

require_backup_env() {
  local missing=()
  [ -n "${WALG_S3_PREFIX:-}" ] || missing+=(WALG_S3_PREFIX)
  [ -n "${AWS_ACCESS_KEY_ID:-}" ] || missing+=(AWS_ACCESS_KEY_ID)
  [ -n "${AWS_SECRET_ACCESS_KEY:-}" ] || missing+=(AWS_SECRET_ACCESS_KEY)
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "[meridian-pg] missing required backup env vars: ${missing[*]}" >&2
    return 1
  fi
}

ensure_postgres_user() {
  if [ "$(id -u)" = "0" ]; then
    exec gosu postgres "$0" "$@"
  fi
}

# Pings a healthchecks.io-style dead-man URL: <url> on ok, <url>/fail on fail.
# Unset URL logs only.
ping_healthcheck() {
  local url="${1:-}"
  local status="${2:-ok}"
  local message="${3:-}"

  if [ -z "$url" ]; then
    echo "[meridian-pg] healthcheck (${status}): ${message:-ok} (URL unset, log only)"
    return 0
  fi

  url="${url%/}"
  local target="$url"
  if [ "$status" != "ok" ]; then
    target="${url}/fail"
  fi

  if ! curl -fsS -m 10 --retry 3 --data-raw "$message" "$target" >/dev/null 2>&1; then
    echo "[meridian-pg] warning: failed to ping healthcheck (${status})" >&2
  fi
}
