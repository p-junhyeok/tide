FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-requests python3-bs4 ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4318 DATA_DIR=/app/.data
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node core ./core
COPY --chown=node:node server ./server
COPY --chown=node:node bin ./bin
COPY --chown=node:node public ./public
COPY --chown=node:node examples ./examples
RUN mkdir -p /app/.data && chown node:node /app/.data
USER node
# Bake database extensions into the image so DB sources work without network access at run time.
RUN node -e "import('@duckdb/node-api').then(async ({DuckDBInstance}) => { const c = await (await DuckDBInstance.create(':memory:')).connect(); for (const e of ['postgres','mysql','sqlite']) await c.run('INSTALL ' + e); })"
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:4318/health',{signal:AbortSignal.timeout(3000)}).then(async r=>{await r.arrayBuffer();process.exit(r.ok?0:1)}).catch(()=>process.exit(1))"
CMD ["node", "server/local.mjs"]
