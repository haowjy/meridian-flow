# Build context is the repository root. Railway: set RAILWAY_DOCKERFILE_PATH=apps/server/Dockerfile
# and the pre-deploy command `bun /app/migrate.mjs` (docs/deploy/runbook.md).
FROM node:26.13.1-bookworm-slim AS build
RUN npm install --global pnpm
# pnpm runs on Node; the build itself runs on Bun
COPY --from=oven/bun:1.4.5-slim /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo
COPY . .
# The release id is baked into the bundle and reported by the server in its x-meridian-release header
ARG MERIDIAN_RELEASE
ENV MERIDIAN_RELEASE=$MERIDIAN_RELEASE CI=true
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @meridian/server build
RUN pnpm exec esbuild packages/database/src/deploy-migrate.ts --bundle --platform=node --format=esm \
      --outfile=/migrate/migrate.mjs

# sharp ships per-platform native packages that nitro traces into .output, so the build and run images must match
FROM oven/bun:1.4.5-slim
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY --from=build /repo/apps/server/.output /app
COPY --from=build /migrate/migrate.mjs /app/migrate.mjs
COPY --from=build /repo/packages/database/src/migrations /app/migrations
COPY --from=build /repo/apps/server/server/domains/packages/builtin/pack /app/builtin/pack
CMD ["bun", "/app/server/index.mjs"]
