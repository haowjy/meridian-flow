# Build context is the repository root. Railway: set RAILWAY_DOCKERFILE_PATH=apps/app/Dockerfile.
FROM node:26.13.1-bookworm-slim AS build
RUN npm install --global pnpm
# pnpm runs on Node; the build itself runs on Bun
COPY --from=oven/bun:1.4.5-slim /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo
COPY . .
ARG MERIDIAN_RELEASE
ENV MERIDIAN_RELEASE=$MERIDIAN_RELEASE CI=true
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @meridian/app build

FROM oven/bun:1.4.5-slim
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /repo/apps/app/.output /app/.output
COPY --from=build /repo/apps/app/scripts/validate-start-env.mjs /app/scripts/validate-start-env.mjs
CMD ["sh", "-c", "bun scripts/validate-start-env.mjs && exec bun .output/server/index.mjs"]
