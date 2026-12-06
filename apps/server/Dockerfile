# Build context is the repository root. Railway: set RAILWAY_DOCKERFILE_PATH=apps/server/Dockerfile
# and the pre-deploy command `node /app/migrate.mjs` (docs/deploy/runbook.md).
FROM node:26.13.1-bookworm-slim AS build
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
# The release id is baked into the bundle and reported by the server in its x-meridian-release header.
# Keep ARG after install so a new commit SHA does not invalidate the install layer.
ARG MERIDIAN_RELEASE
ENV MERIDIAN_RELEASE=$MERIDIAN_RELEASE
RUN pnpm --filter @meridian/server build
RUN pnpm --filter @meridian/database exec esbuild src/deploy-migrate.ts --bundle --platform=node --format=esm \
      --outfile=/migrate/migrate.mjs

# sharp ships per-platform native packages that nitro traces into .output, so the build and run images must match
FROM node:26.13.1-bookworm-slim
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY --from=build /repo/apps/server/.output /app
COPY --from=build /migrate/migrate.mjs /app/migrate.mjs
COPY --from=build /repo/packages/database/src/migrations /app/migrations
COPY --from=build /repo/apps/server/server/domains/packages/builtin/pack /app/builtin/pack
CMD ["node", "/app/server/index.mjs"]
