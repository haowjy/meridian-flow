# Same-origin ingress. Railway: set RAILWAY_DOCKERFILE_PATH=tools/deploy/ingress/Dockerfile.
# Variables: APP_UPSTREAM, SERVER_UPSTREAM (host:port, Railway private names), INGRESS_ORIGIN_SECRET (optional).
FROM caddy:2.10-alpine
COPY tools/deploy/ingress/Caddyfile /etc/caddy/Caddyfile
