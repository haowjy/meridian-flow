# Same-origin ingress for Fly.io (fly/<env>/ingress.toml). Build context is the repository root.
# Variables: APP_UPSTREAM, SERVER_UPSTREAM (host:port over Fly 6PN .internal), INGRESS_ORIGIN_SECRET (required: every request gets a 503 naming it while it is unset).
FROM caddy:2.10-alpine
COPY tools/deploy/ingress/Caddyfile /etc/caddy/Caddyfile
