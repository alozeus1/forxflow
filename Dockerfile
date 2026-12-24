# syntax=docker/dockerfile:1.7
# ForxFlow — multi-stage, non-root, read-only-root-fs friendly image.
# Behind a TLS-intercepting corporate proxy:  docker build --secret id=npm_ca,src=/path/corp-ca.pem --build-arg HTTPS_PROXY=... .

# ---- build the web UI ----
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca npm_config_cafile=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund --update-notifier=false
COPY web/ ./
RUN npm run build

# ---- server dependencies (native better-sqlite3 build) ----
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca npm_config_cafile=/run/secrets/npm_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund --update-notifier=false

# ---- optional: bake Activepieces pieces into the image at exact versions ----
#   docker build --build-arg PIECES="@activepieces/piece-trello@0.9.0 @activepieces/piece-notion@0.8.3" .
# Install scripts never run. Pair with FORXFLOW_PIECES_INSTALL=disabled for immutable production images.
FROM node:22-bookworm-slim AS pieces
ARG PIECES=""
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca npm_config_cafile=/run/secrets/npm_ca; fi; \
    set -e; mkdir -p /pieces; for spec in $PIECES; do \
      pkg="${spec%@*}"; ver="${spec##*@}"; \
      echo "$ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+' || { echo "PIECES entries need exact versions: $spec"; exit 1; }; \
      dir="/pieces/$(echo "$pkg" | sed 's#^@##; s#/#__#')@$ver"; mkdir -p "$dir"; cd "$dir"; echo '{"private":true}' > package.json; \
      npm install --ignore-scripts --omit=dev --no-package-lock --no-audit --no-fund --update-notifier=false "$pkg@$ver"; \
    done

# ---- runtime ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production FORXFLOW_ENV=production FORXFLOW_PORT=5680 FORXFLOW_DATA_DIR=/data FORXFLOW_WEB_DIST=/app/web/dist
WORKDIR /app
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends tini ca-certificates && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data && chown node:node /data
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node bin ./bin
COPY --from=web --chown=node:node /web/dist ./web/dist
COPY --from=pieces --chown=root:root /pieces ./pieces
ENV FORXFLOW_PIECES_DIRS=/app/pieces
USER node
VOLUME ["/data"]
EXPOSE 5680
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.FORXFLOW_PORT||5680)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/src/index.js"]
LABEL org.opencontainers.image.title="ForxFlow" org.opencontainers.image.vendor="Web Forx Technology Limited" org.opencontainers.image.description="Self-hosted workflow automation"
