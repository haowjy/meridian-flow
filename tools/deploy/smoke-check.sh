#!/usr/bin/env bash
# Waits until the environment behind the public origin runs each service's expected release SHA and answers
# the routes the ingress exists to serve with the statuses a working release gives.
#   SMOKE_URL            public origin (the Cloudflare hostname), required
#   SMOKE_WWW_URL        landing site origin (its own Cloudflare hostname), required
#   SMOKE_RELEASE        default release id when per-service vars are unset
#   SMOKE_APP_RELEASE    release id app must report (defaults to SMOKE_RELEASE)
#   SMOKE_SERVER_RELEASE release id server must report (defaults to SMOKE_RELEASE)
#   SMOKE_WWW_RELEASE    release id landing must report (defaults to SMOKE_RELEASE)
#   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET   Cloudflare Access service token; required when CI is set
#   SMOKE_TIMEOUT_SECONDS  default 600
set -euo pipefail

: "${SMOKE_URL:?SMOKE_URL is not set: the public origin of the environment, e.g. https://staging.example.com}"
: "${SMOKE_WWW_URL:?SMOKE_WWW_URL is not set: the public origin of the landing site, e.g. https://www-staging.example.com}"
app_release="${SMOKE_APP_RELEASE:-${SMOKE_RELEASE:-}}"
server_release="${SMOKE_SERVER_RELEASE:-${SMOKE_RELEASE:-}}"
www_release="${SMOKE_WWW_RELEASE:-${SMOKE_RELEASE:-}}"
: "${app_release:?Set SMOKE_APP_RELEASE or SMOKE_RELEASE}"
: "${server_release:?Set SMOKE_SERVER_RELEASE or SMOKE_RELEASE}"
: "${www_release:?Set SMOKE_WWW_RELEASE or SMOKE_RELEASE}"
url="${SMOKE_URL%/}"
www_url="${SMOKE_WWW_URL%/}"
timeout="${SMOKE_TIMEOUT_SECONDS:-600}"

fail() { echo "::error title=Smoke check failed::$*"; exit 1; }

auth=()
if [[ -n "${CF_ACCESS_CLIENT_ID:-}" || -n "${CF_ACCESS_CLIENT_SECRET:-}" || -n "${CI:-}" ]]; then
  : "${CF_ACCESS_CLIENT_ID:?CF_ACCESS_CLIENT_ID is not set (the Cloudflare Access service token id; required in CI)}"
  : "${CF_ACCESS_CLIENT_SECRET:?CF_ACCESS_CLIENT_SECRET is not set (the Cloudflare Access service token secret; required in CI)}"
  auth=(-H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}")
fi

request() { curl --disable --silent --max-time 20 "$@" 2>/dev/null || true; }
fetch() { request ${auth[@]+"${auth[@]}"} "$@"; }

# The app's /healthz answers 200 and carries its release. The server's /api/models answers an unauthenticated
# request 401 and any status carries x-meridian-release.
probe_app() {
  app_status="$(fetch -o /dev/null -w '%{http_code}' "${url}/healthz")"
  app="$(fetch "${url}/healthz" | jq -er '.release' 2>/dev/null || true)"
}
probe_server() {
  local headers
  headers="$(fetch -D - -o /dev/null "${url}/api/models" | tr -d '\r')"
  server_status="$(awk 'NR==1{print $2}' <<<"$headers")"
  server="$(awk -F': ' 'tolower($1)=="x-meridian-release"{print $2}' <<<"$headers")"
}

deadline=$((SECONDS + timeout))
while true; do
  probe_app
  probe_server
  if [[ "$app_status" == 200 && "$app" == "$app_release" && "$server_status" == 401 && "$server" == "$server_release" ]]; then break; fi
  if ((SECONDS >= deadline)); then
    fail "${url} did not answer as expected releases within ${timeout}s (app /healthz: status ${app_status:-000}, release '${app:-none}', want '${app_release}'; server /api/models: status ${server_status:-000}, release '${server:-none}', want '${server_release}'; wanted statuses 200 and 401). Check the deploys in Railway and that Cloudflare Access lets the service token in."
  fi
  sleep 10
done
echo "app (${app_release}) and server (${server_release}) answer as expected"

# A websocket upgrade must reach the server and complete: the key is 16 random bytes, base64 encoded.
# The app would answer 404 and a blocked path 403.
while true; do
  ws_status="$(fetch --http1.1 --max-time 5 -o /dev/null -w '%{http_code}' \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H "Sec-WebSocket-Key: $(head -c 16 /dev/urandom | base64)" "${url}/ws/loro")"
  if [[ "$ws_status" == 101 ]]; then break; fi
  if ((SECONDS >= deadline)); then fail "/ws/loro answered ${ws_status:-000}, not a 101 upgrade, within ${timeout}s"; fi
  sleep 5
done
echo "/ws/loro upgraded"

while true; do
  landing="$(fetch -w '\n%{http_code}' "${www_url}/")"
  landing_status="${landing##*$'\n'}"
  if [[ "$landing_status" == 200 &&
    "$landing" == *"<meta name=\"meridian-release\" content=\"${www_release}\""* &&
    "$landing" == *"action=\"${url}/signup\""* ]]; then break; fi
  if ((SECONDS >= deadline)); then
    fail "${www_url}/ did not serve release ${www_release} with a signup form for ${url}/signup within ${timeout}s (status ${landing_status:-000}). Check the Pages deploy, STAGING_URL and Cloudflare Access."
  fi
  sleep 5
done
echo "${www_url}/ serves release ${www_release} and links to ${url}/signup"

if [[ -n "${CF_ACCESS_CLIENT_ID:-}" ]]; then
  # Without a Meridian session, the app sends / through logout to clear local state.
  app_root="$(fetch -o /dev/null -w '%{http_code} %{redirect_url}' "${url}/")"
  if [[ "$app_root" != "307 ${url}/logout?return=%2F" ]]; then
    fail "with the Access service token, ${url}/ answered ${app_root%% *}, not the app's 307 redirect to /logout?return=%2F"
  fi
  echo "${url}/ serves the app redirect with the Access service token"

  access_login='^302 https://[a-zA-Z0-9-]+\.cloudflareaccess\.com/cdn-cgi/access/login/'
  for origin in "$url" "$www_url"; do
    anon="$(request -o /dev/null -w '%{http_code} %{redirect_url}' "${origin}/")"
    if [[ ! "$anon" =~ $access_login ]]; then
      fail "without the Access service token, ${origin}/ answered ${anon%% *}, not a Cloudflare Access login redirect"
    fi
    echo "${origin}/ redirects to the Access login without a token"
  done
fi
echo "Smoke check passed for ${url} and ${www_url}"
