# Build context is the repository root. Deployed via fly/<env>/app.toml (docs/deploy/runbook.md).
# Runs Caddy (public ingress on INGRESS_PORT=8080) and the Node app (127.0.0.1:3000) together.
FROM caddy:2.10 AS caddy

FROM node:26-bookworm-slim AS build
RUN npm install --global pnpm
WORKDIR /repo
ENV CI=true
# Copy manifests, lockfile and patches before source so the install layer stays cached across source-only edits.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY apps/app/package.json apps/app/
COPY apps/server/package.json apps/server/
COPY apps/www/package.json apps/www/
COPY packages/agent-edit/package.json packages/agent-edit/
COPY packages/command-driver/package.json packages/command-driver/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/document-model/package.json packages/document-model/
COPY packages/loro-prosemirror/package.json packages/loro-prosemirror/
COPY packages/markup/package.json packages/markup/
COPY packages/project-tree/package.json packages/project-tree/
COPY packages/prosemirror-schema/package.json packages/prosemirror-schema/
COPY packages/thread-client/package.json packages/thread-client/
COPY tools/dev/package.json tools/dev/
COPY tools/mf/package.json tools/mf/
COPY tools/qa/package.json tools/qa/
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
# Keep ARG after install so a new commit SHA does not invalidate the install layer.
ARG MERIDIAN_RELEASE
ENV MERIDIAN_RELEASE=$MERIDIAN_RELEASE
RUN pnpm --filter @meridian/app build

FROM node:26-bookworm-slim
ENV NODE_ENV=production HOST=127.0.0.1 PORT=3000 INGRESS_PORT=8080
WORKDIR /app
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY --from=build /repo/apps/app/.output /app/.output
COPY --from=build /repo/apps/app/scripts/validate-start-env.mjs /app/scripts/validate-start-env.mjs
COPY --from=build /repo/apps/app/scripts/entrypoint.sh /app/scripts/entrypoint.sh
COPY --from=build /repo/apps/app/Caddyfile /etc/caddy/Caddyfile
RUN chmod 0755 /app/scripts/entrypoint.sh
ENTRYPOINT ["/app/scripts/entrypoint.sh"]
