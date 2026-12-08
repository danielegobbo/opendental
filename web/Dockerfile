FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && install -d -o node -g node /data
COPY modules ./modules

USER node
EXPOSE 3080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD ["node", "-e", "const origin = new URL(process.env.OPENDENTAL_PUBLIC_ORIGIN ?? 'http://127.0.0.1:' + (process.env.AGENDA_LOOPBACK_PORT ?? 3080)); require('node:http').get({ host: '127.0.0.1', port: 3080, path: '/healthz', headers: { Host: origin.host } }, response => { response.resume(); process.exitCode = response.statusCode === 204 ? 0 : 1; }).on('error', () => { process.exitCode = 1; });"]
CMD ["node", "modules/agenda/server.mjs"]
