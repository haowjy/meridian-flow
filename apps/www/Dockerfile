# Build context is the repository root. Railway: set RAILWAY_DOCKERFILE_PATH=apps/www/Dockerfile.
FROM node:26.13.1-bookworm-slim AS build
RUN npm install --global pnpm@12.21.0
WORKDIR /repo
COPY . .
ARG MERIDIAN_RELEASE
ENV MERIDIAN_RELEASE=$MERIDIAN_RELEASE CI=true
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @meridian/www build

FROM node:26.13.1-bookworm-slim
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /repo/apps/www/.output /app/.output
CMD ["node", ".output/server/index.mjs"]
