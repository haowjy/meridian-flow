#!/usr/bin/env bash
# Shared environment defaults and helpers for Meridian Postgres backup scripts.

export PGDATA="${PGDATA:-/var/lib/postgresql/19/docker}"
export PGHOST="${PGHOST:-/var/run/postgresql}"
export PGUSER="${PGUSER:-${POSTGRES_USER:-postgres}}"
export PGDATABASE="${PGDATABASE:-${POSTGRES_DB:-$PGUSER}}"
export BACKUP_ENV="${BACKUP_ENV:-${APP_ENV:-unknown}}"

# R2-compatible defaults for WAL-G's AWS SDK v2 client.
# Default SDK v2 request/response checksums break R2 multipart uploads.
export AWS_REGION="${AWS_REGION:-auto}"
export AWS_S3_FORCE_PATH_STYLE="${AWS_S3_FORCE_PATH_STYLE:-true}"
export AWS_REQUEST_CHECKSUM_CALCULATION="${AWS_REQUEST_CHECKSUM_CALCULATION:-WHEN_REQUIRED}"
export AWS_RESPONSE_CHECKSUM_VALIDATION="${AWS_RESPONSE_CHECKSUM_VALIDATION:-WHEN_REQUIRED}"

join_semicolon() {
  if [ "$#" -eq 0 ]; then
    return 0
  fi
  local joined
  printf -v joined '; %s' "$@"
  printf '%s' "${joined#; }"
}

# Checks required backup env vars and WALG_S3_PREFIX format. Prints errors to stderr
# and returns 1 on problems; callers decide whether to continue (entrypoint) or fail (jobs).
check_backup_env() {
  local issues=()
  if [ -z "${WALG_S3_PREFIX:-}" ]; then
    issues+=("WALG_S3_PREFIX unset")
  elif [[ "${WALG_S3_PREFIX}" != s3://* ]]; then
    issues+=("WALG_S3_PREFIX must start with s3://")
  else
    local bucket="${WALG_S3_PREFIX#s3://}"
    bucket="${bucket%%/*}"
    if [ -z "$bucket" ]; then
      issues+=("WALG_S3_PREFIX missing bucket name")
    fi
  fi
  [ -n "${AWS_ACCESS_KEY_ID:-}" ] || issues+=("AWS_ACCESS_KEY_ID unset")
  [ -n "${AWS_SECRET_ACCESS_KEY:-}" ] || issues+=("AWS_SECRET_ACCESS_KEY unset")
  [ -n "${AWS_ENDPOINT:-}" ] || issues+=("AWS_ENDPOINT unset")
  if [ "${#issues[@]}" -gt 0 ]; then
    echo "[meridian-pg] backup config invalid: $(join_semicolon "${issues[@]}")" >&2
    return 1
  fi
}

ensure_postgres_user() {
  if [ "$(id -u)" = "0" ]; then
    exec gosu postgres "$0" "$@"
  fi
}

_json_escape() {
  local s="${1:-}"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\t'/\\t}"
  # Strip remaining ASCII control chars (0x00-0x1f).
  s="$(printf '%s' "$s" | tr -d '\000-\037')"
  printf '%s' "$s"
}

# Writes heartbeats/<job>.json to the backups R2/S3 bucket using the DB's AWS credentials.
# A write failure logs loudly to stderr and returns 0 so it never masks a job's own status.
write_heartbeat() {
  local job="${1:?job name required}"
  local status="${2:-ok}"
  local detail="${3:-}"
  # Keep the end: a failed job's log tail ends with the error the alert must show.
  if [ "${#detail}" -gt 2000 ]; then
    detail="...${detail: -1997}"
  fi

  local timestamp
  timestamp="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

  if [ -z "${WALG_S3_PREFIX:-}" ] || [[ "${WALG_S3_PREFIX}" != s3://* ]]; then
    echo "[meridian-pg] ERROR: cannot write ${job} (${status}) heartbeat: WALG_S3_PREFIX is unset or not s3://" >&2
    return 0
  fi

  local bucket="${WALG_S3_PREFIX#s3://}"
  bucket="${bucket%%/*}"
  if [ -z "$bucket" ]; then
    echo "[meridian-pg] ERROR: cannot write ${job} (${status}) heartbeat: no bucket in WALG_S3_PREFIX" >&2
    return 0
  fi

  if [ -z "${AWS_ENDPOINT:-}" ] || [ -z "${AWS_ACCESS_KEY_ID:-}" ] || [ -z "${AWS_SECRET_ACCESS_KEY:-}" ]; then
    echo "[meridian-pg] ERROR: cannot write ${job} (${status}) heartbeat to s3://${bucket}/heartbeats/${job}.json: AWS_ENDPOINT or credentials missing" >&2
    return 0
  fi

  local payload
  payload="$(printf '{"job":"%s","environment":"%s","status":"%s","timestamp":"%s","detail":"%s"}\n' \
    "$(_json_escape "$job")" \
    "$(_json_escape "$BACKUP_ENV")" \
    "$(_json_escape "$status")" \
    "$timestamp" \
    "$(_json_escape "$detail")")"

  local url="${AWS_ENDPOINT%/}/${bucket}/heartbeats/${job}.json"
  local curl_user="${AWS_ACCESS_KEY_ID}:${AWS_SECRET_ACCESS_KEY}"
  curl_user="${curl_user//\\/\\\\}"
  curl_user="${curl_user//\"/\\\"}"

  local err_out
  if ! err_out="$(printf 'user = "%s"\n' "$curl_user" | curl -fsS -m 10 --retry 3 \
    -K - \
    --aws-sigv4 "aws:amz:${AWS_REGION}:s3" \
    -X PUT \
    -H "Content-Type: application/json" \
    --data-raw "$payload" \
    "$url" 2>&1)"; then
    echo "[meridian-pg] ERROR: failed to write ${job} (${status}) heartbeat to ${url}: ${err_out}" >&2
  fi
  return 0
}
