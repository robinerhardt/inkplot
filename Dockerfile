# SPDX-License-Identifier: AGPL-3.0-only
# InkPlot — self-hosted handwriting & pen-plotter studio.
# Multi-arch (linux/amd64, linux/arm64): everything is pure JavaScript, no native modules.

ARG NODE_IMAGE=node:24-alpine

# ---------- build ----------
# Runs on the build machine's own platform: the output is architecture-independent JavaScript.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/server apps/server
COPY apps/web apps/web
COPY ai-toolkit ai-toolkit
RUN npm run build

# ---------- production dependencies only (server + core) ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w @inkplot/server -w @inkplot/core

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runtime
ARG VERSION=dev
ARG SOURCE_URL=https://github.com/robinerhardt/inkplot
LABEL org.opencontainers.image.title="InkPlot" \
      org.opencontainers.image.description="Self-hosted handwriting studio and pen-plotter controller" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="${SOURCE_URL}" \
      org.opencontainers.image.version="${VERSION}"

ENV NODE_ENV=production \
    INKPLOT_HOST=0.0.0.0 \
    INKPLOT_PORT=8787 \
    INKPLOT_DATA_DIR=/data \
    INKPLOT_WEB_DIR=/app/apps/web/dist \
    INKPLOT_SOURCE_URL=${SOURCE_URL}

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./
COPY --from=build /src/packages/core/package.json packages/core/
COPY --from=build /src/packages/core/dist packages/core/dist
COPY --from=build /src/apps/server/package.json apps/server/
COPY --from=build /src/apps/server/dist apps/server/dist
COPY --from=build /src/apps/web/dist apps/web/dist
COPY LICENSE THIRD_PARTY_NOTICES.md README.md ./

# The image's own "node" user (uid 1000) owns the data volume; nothing runs as root.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.INKPLOT_PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/server/dist/main.js"]
