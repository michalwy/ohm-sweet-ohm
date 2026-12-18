FROM node:26.13.1-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
# Node 25+ no longer bundles corepack; install it so `pnpm` follows the
# packageManager pin in package.json.
RUN npm install -g corepack@0.36.0 \
  && corepack enable pnpm

FROM base AS deps
# pnpm-workspace.yaml carries onlyBuiltDependencies/allowBuilds; without it pnpm 11
# aborts install with ERR_PNPM_IGNORED_BUILDS for prisma/esbuild/sharp/etc.
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml ./
RUN pnpm install

FROM base AS dev
WORKDIR /workspace

FROM deps AS build
COPY . .
RUN BETTER_AUTH_URL=http://localhost:3000 \
  BETTER_AUTH_SECRET=ohm-sweet-ohm-local-build-auth-secret \
  pnpm prisma:generate \
  && BETTER_AUTH_URL=http://localhost:3000 \
  BETTER_AUTH_SECRET=ohm-sweet-ohm-local-build-auth-secret \
  pnpm build

FROM base AS runner
ENV NODE_ENV=production
# node_modules is baked into this image; do not let pnpm's verify-deps-before-run
# check auto-run `pnpm install` when starting scripts (pnpm start / migrate). That
# install would otherwise fail with ERR_PNPM_IGNORED_BUILDS, since the build-scripts
# allowlist lives in pnpm-workspace.yaml. Disable the check and ship the workspace
# file as a safety net.
ENV npm_config_verify_deps_before_run=false
# Release version, injected by CI from the git tag; shown in the app UI.
ARG OSO_VERSION=dev
ENV OSO_VERSION=$OSO_VERSION
# The committer time of the commit built (ISO 8601), injected by CI; empty outside a release. Tells
# a feedback reporter whether this build contains their fix (ADR 0041).
ARG OSO_COMMIT_DATE=
ENV OSO_COMMIT_DATE=$OSO_COMMIT_DATE
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
# The worker runs via tsx with scripts/tsconfig.json, which extends the root
# tsconfig.json, so the root config must be present at runtime too.
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/src ./src
COPY --from=build /app/scripts ./scripts
EXPOSE 3000
# The web process, started by node itself (not through pnpm or a shell) so that `docker stop`'s
# SIGTERM reaches Next.js, which then takes no new requests and finishes the running ones (#550).
# It does not migrate: the migration step is `pnpm migrate`, run before it (docker-compose.prod.yml).
# The worker is `node node_modules/tsx/dist/cli.mjs --tsconfig scripts/tsconfig.json
# scripts/workspace-deletion-worker.ts` (`pnpm worker`).
CMD ["node", "node_modules/next/dist/bin/next", "start"]
