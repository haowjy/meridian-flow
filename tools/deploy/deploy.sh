#!/usr/bin/env bash
set -euo pipefail

environment="${1:-}"
release_sha="${2:-${GITHUB_SHA:-}}"
missing=()

if [[ "$environment" != staging && "$environment" != production ]]; then
  missing+=("deployment environment (<staging|production>) — pass as the first argument")
fi
if [[ -z "${RAILWAY_TOKEN:-}" ]]; then
  missing+=("RAILWAY_TOKEN — set it as a GitHub environment secret in staging or production")
fi
if [[ -z "$release_sha" ]]; then
  missing+=("GITHUB_SHA or explicit SHA — GitHub supplies GITHUB_SHA; locally pass it as the second argument")
elif [[ ! "$release_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
  missing+=("GITHUB_SHA / explicit SHA must be a full 40-character commit hash")
fi
for tool in railway jq; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    missing+=("$tool executable — install the pinned Railway CLI @railway/cli@5.62.1 and jq")
  fi
done

if ((${#missing[@]})); then
  message="$(printf '%s; ' "${missing[@]}")"
  printf '::error::Deployment configuration is incomplete: %s\n' "${message%; }" >&2
  exit 2
fi

project="meridian-flow"
deployment_timeout="${RAILWAY_DEPLOYMENT_TIMEOUT_SECONDS:-900}"
poll_interval="${RAILWAY_POLL_INTERVAL_SECONDS:-10}"
if [[ ! "$deployment_timeout" =~ ^[1-9][0-9]*$ || ! "$poll_interval" =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::RAILWAY_DEPLOYMENT_TIMEOUT_SECONDS and RAILWAY_POLL_INTERVAL_SECONDS must be positive integers." >&2
  exit 2
fi

for service in server app www ingress; do
  echo "Setting MERIDIAN_RELEASE_SHA on $service ($environment) without deploying."
  railway variable set "MERIDIAN_RELEASE_SHA=$release_sha" \
    --service "$service" --environment "$environment" --project "$project" --skip-deploys
done

wait_for_deployment() {
  local service="$1" deployment_id="$2" deadline=$((SECONDS + deployment_timeout)) status
  echo "Waiting up to ${deployment_timeout}s for $service deployment $deployment_id."
  while ((SECONDS < deadline)); do
    local deployments
    if ! deployments="$(railway deployment list --service "$service" --environment "$environment" --project "$project" --limit 100 --json)"; then
      echo "::error::Could not query Railway deployment status for $service ($deployment_id)." >&2
      return 1
    fi
    status="$(jq -r --arg id "$deployment_id" '[.. | objects | select((.id? == $id) or (.deploymentId? == $id)) | .status // empty] | first // empty' <<<"$deployments")"
    case "$status" in
      SUCCESS)
        echo "$service deployment $deployment_id reached SUCCESS."
        return 0
        ;;
      FAILED|CRASHED|REMOVED|CANCELED|CANCELLED)
        echo "::error::$service deployment $deployment_id reached $status. Fetch logs with: railway logs $deployment_id --service $service --environment $environment --project $project --lines 100" >&2
        return 1
        ;;
      "")
        echo "Deployment $deployment_id is not yet present in the $service status list."
        ;;
      *)
        echo "$service deployment status: $status"
        ;;
    esac
    sleep "$poll_interval"
  done
  echo "::error::Timed out waiting for $service deployment $deployment_id after ${deployment_timeout}s. Fetch logs with: railway logs $deployment_id --service $service --environment $environment --project $project --lines 100" >&2
  return 1
}

deploy_and_wait() {
  local service="$1" output deployment_id
  echo "Uploading root build context and deploying $service to $environment at $release_sha."
  if ! output="$(railway up --detach --json --service "$service" --environment "$environment" --project "$project" . 2>&1)"; then
    printf '%s\n' "$output" >&2
    echo "::error::Railway upload/deploy failed for $service ($environment)." >&2
    return 1
  fi
  printf '%s\n' "$output"
  deployment_id="$(jq -rs '[.[] | .. | objects | select(has("deploymentId") or has("id")) | (.deploymentId // .id)] | last // empty' <<<"$output")"
  if [[ -z "$deployment_id" ]]; then
    echo "::error::Railway upload for $service returned no deployment ID; refusing to report success." >&2
    return 1
  fi
  wait_for_deployment "$service" "$deployment_id"
}

# Migrations and the verified backup are the server's pre-deploy gate. No
# dependent app is started until the server has reached SUCCESS.
deploy_and_wait server
for service in app www ingress; do
  deploy_and_wait "$service"
done
