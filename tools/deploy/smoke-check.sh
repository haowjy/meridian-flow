#!/usr/bin/env bash
# Waits until the environment behind the public origin runs the release SHA, then checks the
# routes the ingress exists to serve. Fails with the missing input or the failing check.
#   SMOKE_URL            public origin (the Cloudflare hostname), required
#   SMOKE_RELEASE        release id both services must report, required
#   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET   Cloudflare Access service token, when Access guards the origin
#   SMOKE_TIMEOUT_SECONDS  default 600
set -euo pipefail

: "${SMOKE_URL:?SMOKE_URL is not set: the public origin of the environment, e.g. https://staging.example.com}"
: "${SMOKE_RELEASE:?SMOKE_RELEASE is not set: the release id the deploy built}"
url="${SMOKE_URL%/}"
timeout="${SMOKE_TIMEOUT_SECONDS:-600}"

auth=()
if [[ -n "${CF_ACCESS_CLIENT_ID:-}" || -n "${CF_ACCESS_CLIENT_SECRET:-}" ]]; then
  : "${CF_ACCESS_CLIENT_ID:?CF_ACCESS_CLIENT_ID is set without CF_ACCESS_CLIENT_SECRET}"
  : "${CF_ACCESS_CLIENT_SECRET:?CF_ACCESS_CLIENT_SECRET is set without CF_ACCESS_CLIENT_ID}"
  auth=(-H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}")
fi

fetch() { curl --silent --show-error --max-time 20 ${auth[@]+"${auth[@]}"} "$@"; }

# /healthz is the app's and carries its release. /api/models is the server's; any status carries x-meridian-release.
app_release() { fetch "${url}/healthz" | jq -er '.release' 2>/dev/null || true; }
server_release() { fetch -D - -o /dev/null "${url}/api/models" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-meridian-release"{print $2}'; }

deadline=$((SECONDS + timeout))
while true; do
  app="$(app_release)"
  server="$(server_release)"
  if [[ "$app" == "$SMOKE_RELEASE" && "$server" == "$SMOKE_RELEASE" ]]; then break; fi
  if ((SECONDS >= deadline)); then
    echo "::error title=Smoke check failed::${url} did not report release ${SMOKE_RELEASE} within ${timeout}s (app: '${app:-none}', server: '${server:-none}'). Check the deploys in Railway and that Cloudflare Access lets the service token in."
    exit 1
  fi
  sleep 10
done
echo "app and server report release ${SMOKE_RELEASE}"

# A websocket upgrade must reach the server, which answers an unauthenticated one with a status of its own;
# the app would answer 404 and a blocked path 403.
ws_status="$(fetch -o /dev/null -w '%{http_code}' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: c21va2UtY2hlY2stbm9uY2U=' --max-time 10 "${url}/ws/loro" || true)"
case "$ws_status" in
  101 | 400 | 401) echo "/ws/loro reached the server (status ${ws_status})" ;;
  *) echo "::error title=Smoke check failed::/ws/loro answered ${ws_status}, not an upgrade or a server refusal"; exit 1 ;;
esac
echo "Smoke check passed for ${url}"
