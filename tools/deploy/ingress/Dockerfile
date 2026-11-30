# Same-origin ingress. Railway: set RAILWAY_DOCKERFILE_PATH=tools/deploy/ingress/Dockerfile.
# Variables: APP_UPSTREAM, SERVER_UPSTREAM (host:port, Railway private names), INGRESS_ORIGIN_SECRET (required: every request gets a 503 naming it while it is unset).
FROM caddy:2.10-alpine
COPY tools/deploy/ingress/Caddyfile /etc/caddy/Caddyfile
