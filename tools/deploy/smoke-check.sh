#!/usr/bin/env bash
# Waits until the environment behind the public origin runs the release SHA and answers the routes the ingress
# exists to serve with the statuses a working release gives. Fails with the missing input or the failing check.
#   SMOKE_URL            public origin (the Cloudflare hostname), required
#   SMOKE_WWW_URL        landing site origin (its own Cloudflare hostname), required
#   SMOKE_RELEASE        release id both services must report, required
#   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET   Cloudflare Access service token; required when CI is set
#   SMOKE_TIMEOUT_SECONDS  default 600
set -euo pipefail

: "${SMOKE_URL:?SMOKE_URL is not set: the public origin of the environment, e.g. https://staging.example.com}"
: "${SMOKE_WWW_URL:?SMOKE_WWW_URL is not set: the public origin of the landing site, e.g. https://www-staging.example.com}"
: "${SMOKE_RELEASE:?SMOKE_RELEASE is not set: the release id the deploy built}"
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

# Prints nothing when the connection failed: a failed request is retried, not fatal
fetch() { curl --silent --max-time 20 ${auth[@]+"${auth[@]}"} "$@" 2>/dev/null || true; }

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
  if [[ "$app_status" == 200 && "$app" == "$SMOKE_RELEASE" && "$server_status" == 401 && "$server" == "$SMOKE_RELEASE" ]]; then break; fi
  if ((SECONDS >= deadline)); then
    fail "${url} did not answer as release ${SMOKE_RELEASE} within ${timeout}s (app /healthz: status ${app_status:-000}, release '${app:-none}'; server /api/models: status ${server_status:-000}, release '${server:-none}'; wanted 200 and 401). Check the deploys in Railway and that Cloudflare Access lets the service token in."
  fi
  sleep 10
done
echo "app and server answer as release ${SMOKE_RELEASE}"

# A websocket upgrade must reach the server and complete: the key is 16 random bytes, base64 encoded.
# The app would answer 404 and a blocked path 403.
while true; do
  ws_status="$(curl --silent --http1.1 --max-time 5 -o /dev/null -w '%{http_code}' ${auth[@]+"${auth[@]}"} \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H "Sec-WebSocket-Key: $(head -c 16 /dev/urandom | base64)" "${url}/ws/loro" 2>/dev/null || true)"
  if [[ "$ws_status" == 101 ]]; then break; fi
  if ((SECONDS >= deadline)); then fail "/ws/loro answered ${ws_status:-000}, not a 101 upgrade, within ${timeout}s"; fi
  sleep 5
done
echo "/ws/loro upgraded"

# A 200 alone could be an unrelated page. Check the form points back to this environment's app.
while true; do
  landing="$(fetch -w '\n%{http_code}' "${www_url}/")"
  landing_status="${landing##*$'\n'}"
  if [[ "$landing_status" == 200 && "$landing" == *"action=\"${url}/signup\""* ]]; then break; fi
  if ((SECONDS >= deadline)); then
    fail "${www_url}/ did not serve a landing page linking to ${url}/signup within ${timeout}s (status ${landing_status:-000}). Check the Pages deploy, STAGING_URL and Cloudflare Access."
  fi
  sleep 5
done
echo "${www_url}/ serves the landing page"

# Both origins must refuse a request without the service token or send it to the Access login.
if [[ ${#auth[@]} -gt 0 ]]; then
  for origin in "$url" "$www_url"; do
    anon="$(curl --silent --max-time 20 -o /dev/null -w '%{http_code} %{redirect_url}' "${origin}/" 2>/dev/null || true)"
    case "$anon" in
      401* | 403* | "302 https://"*.cloudflareaccess.com/*) echo "an unauthenticated request to ${origin}/ is refused" ;;
      *) fail "an unauthenticated request to ${origin}/ answered '${anon}', not an Access refusal or login redirect: Cloudflare Access is not protecting the origin" ;;
    esac
  done
fi
echo "Smoke check passed for ${url} and ${www_url}"
