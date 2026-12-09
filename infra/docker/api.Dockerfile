# Build context: apps/api (self-contained -- it imports nothing from libs/,
# unlike apps/web/mobile). Build from the repo root with:
#   docker build -f infra/docker/api.Dockerfile --target runtime apps/api
#   docker build -f infra/docker/api.Dockerfile --target migrate apps/api
#
# Two published images, both small on purpose (the VPS disk filled up when
# they were ~2.2 GB each):
#   - runtime: the API. Production dependencies only, no sources, no npm
#     cache, no Prisma CLI.
#   - migrate: `prisma migrate deploy` + the compiled seed/maintenance
#     scripts (dist/prisma/*.js) run by docker-compose.prod.yml's `migrate`
#     service and the seed/import workflows. Prisma CLI + Prisma client only.
#
# node:22-slim (Debian/glibc), not -alpine: Chrome Headless Shell (match
# recap videos, @remotion/renderer) only ships glibc builds, and argon2's
# native addon is safest on glibc. The Prisma driver adapter
# (@prisma/adapter-pg) has no native query engine.

# --- Full install + compile (never published) -------------------------------
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx prisma generate && npm run build

# --- API production dependencies ---------------------------------------------
FROM node:22-slim AS runtime-deps
WORKDIR /app
COPY package*.json ./
COPY scripts/prune-node-modules.cjs ./scripts/
# The cache goes to a throwaway directory removed in the same layer, so no
# copy of every tarball ends up in the image. prune-node-modules drops what
# --omit=dev still installs (Prisma CLI pulled in as an optional peer of
# @prisma/client, musl-only native binaries) -- see the script.
RUN npm ci --omit=dev --no-audit --no-fund --cache /tmp/npm-cache \
  && node scripts/prune-node-modules.cjs \
  && rm -rf /tmp/npm-cache scripts

# --- migrate dependencies: Prisma CLI + client, and what the scripts load ---
FROM node:22-slim AS migrate-deps
WORKDIR /app
COPY package*.json ./
COPY scripts/prune-node-modules.cjs ./scripts/
# package.json reduced to the packages dist/prisma/*.js and prisma.config.ts
# require (Prisma client + pg adapter, dotenv, argon2 for create-super-admin)
# plus the Prisma CLI. `npm install` keeps the lockfile's exact versions for
# everything still needed. The `zod` override points at a dependency that
# is no longer listed, so it goes too.
RUN node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));const all={...p.dependencies,...p.devDependencies};p.dependencies=Object.fromEntries(['@prisma/client','@prisma/adapter-pg','dotenv','argon2','prisma'].map(k=>[k,all[k]]));delete p.devDependencies;delete p.scripts;delete p.jest;if(p.overrides)delete p.overrides.zod;fs.writeFileSync('package.json',JSON.stringify(p,null,2))" \
  && npm install --omit=dev --no-audit --no-fund --cache /tmp/npm-cache \
  && node scripts/prune-node-modules.cjs --keep-dev-optional \
  && rm -rf /tmp/npm-cache scripts

# --- migrate image -------------------------------------------------------------
FROM node:22-slim AS migrate
WORKDIR /app
ENV NODE_ENV=production
COPY --from=migrate-deps /app/node_modules ./node_modules
COPY --from=migrate-deps /app/package.json ./package.json
COPY prisma.config.ts ./
# schema + migrations, plus the data/assets the seed and import scripts read.
COPY prisma ./prisma
COPY --from=build /app/dist/prisma ./dist/prisma
COPY --from=build /app/dist/generated ./dist/generated
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/prisma/seed.js"]

# --- API image -----------------------------------------------------------------
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# Shared libs Chrome Headless Shell needs to run (see
# https://www.remotion.dev/docs/miscellaneous/linux-dependencies), for the
# src/recap match-recap video renderer. Runtime packages only (libgbm1 /
# libxkbcommon0 provide the same .so files as the -dev packages Remotion's
# list names, without headers and toolchain). Unpinned on purpose -- per
# Remotion's own Docker guidance, pinned versions eventually vanish from
# Debian's rotating repos; libasound2 was renamed libasound2t64 on newer
# bases, so try both.
RUN apt-get update && apt-get install -y --no-install-recommends \
  libnss3 libdbus-1-3 libatk1.0-0 libxrandr2 libxkbcommon0 \
  libxfixes3 libxcomposite1 libxdamage1 libgbm1 libcups2 \
  libcairo2 libpango-1.0-0 libatk-bridge2.0-0 \
  && (apt-get install -y --no-install-recommends libasound2t64 \
  || apt-get install -y --no-install-recommends libasound2) \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY package.json ./
# dist/ is self-contained: tsc compiles apps/api/generated/prisma's .ts
# files into dist/generated/prisma alongside dist/src, so PrismaService's
# `require('../../generated/prisma/client')` resolves without copying
# anything from outside dist/. dist/prisma's maintenance scripts stay
# (update-world-cup-2026.yml runs one in this image).
COPY --from=build /app/dist ./dist

# Pre-download Chrome Headless Shell into node_modules/.remotion at build
# time (official guidance: https://www.remotion.dev/docs/docker), so the
# first render doesn't pay for it and doesn't need outbound network access
# at runtime.
RUN node -e "require('@remotion/renderer').ensureBrowser().then(()=>process.exit(0)).catch((e)=>{console.error(e);process.exit(1)})"

RUN groupadd --gid 1001 nodejs \
  && useradd --uid 1001 --gid nodejs --no-create-home nestjs
# uploads/ is where team logos and other uploaded files get written at
# runtime -- docker-compose.prod.yml mounts a named volume over this path.
# Docker seeds a brand-new named volume from the image's contents *and
# ownership* at that path on first mount, so creating + chown-ing it here
# (before USER) is what lets nestjs (uid 1001) write to it.
RUN mkdir -p /app/uploads && chown -R nestjs:nodejs /app/uploads
USER nestjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/src/main.js"]
