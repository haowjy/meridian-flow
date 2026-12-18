#!/usr/bin/env bash
# Entrypoint for the Meridian Flow app machine: supervises the Node SSR app (localhost)
# and Caddy (public ingress). SIGTERM/SIGINT stops both cleanly; either process exiting
# unexpectedly stops the other and exits non-zero so Fly restarts the machine.
set -euo pipefail

node /app/scripts/validate-start-env.mjs

stopping=0
app_pid=""
caddy_pid=""

shutdown() {
  if [ "$stopping" = "1" ]; then
    return
  fi
  stopping=1
  echo "[meridian-app] stop signal received; shutting down caddy and app..."
  if [ -n "$caddy_pid" ] && kill -0 "$caddy_pid" 2>/dev/null; then
    kill -TERM "$caddy_pid" 2>/dev/null || true
  fi
  if [ -n "$app_pid" ] && kill -0 "$app_pid" 2>/dev/null; then
    kill -TERM "$app_pid" 2>/dev/null || true
  fi
}

trap shutdown TERM INT

node /app/.output/server/index.mjs &
app_pid=$!

# Wait until the Node app accepts connections on localhost before opening Caddy's public port,
# so Fly's TCP health check only passes when both processes are ready.
app_port="${PORT:-3000}"
while true; do
  if [ "$stopping" = "1" ]; then
    wait "$app_pid" 2>/dev/null || true
    exit 0
  fi
  if ! kill -0 "$app_pid" 2>/dev/null; then
    wait "$app_pid"
    exit $?
  fi
  if (exec 3<>"/dev/tcp/127.0.0.1/${app_port}") 2>/dev/null; then
    exec 3>&-
    break
  fi
  sleep 0.1
done

caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
caddy_pid=$!

set +e
wait -n "$app_pid" "$caddy_pid"
exit_code=$?
set -e

if [ "$stopping" = "1" ]; then
  wait "$caddy_pid" 2>/dev/null || true
  wait "$app_pid" 2>/dev/null || true
  exit 0
fi

if ! kill -0 "$app_pid" 2>/dev/null; then
  echo "[meridian-app] app exited unexpectedly (status $exit_code); stopping caddy" >&2
  kill -TERM "$caddy_pid" 2>/dev/null || true
  wait "$caddy_pid" 2>/dev/null || true
  exit "${exit_code:-1}"
fi

echo "[meridian-app] caddy exited unexpectedly (status $exit_code); stopping app" >&2
kill -TERM "$app_pid" 2>/dev/null || true
wait "$app_pid" 2>/dev/null || true
exit "${exit_code:-1}"
