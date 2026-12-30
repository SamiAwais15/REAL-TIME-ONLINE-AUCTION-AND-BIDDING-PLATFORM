FROM node:24-bookworm-slim AS ui
WORKDIR /build
COPY client/package*.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY client/ ./
RUN npm run build

FROM node:24-bookworm-slim AS dependencies
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-fund --no-audit

FROM mongo:8.0
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
WORKDIR /app/server
COPY --from=dependencies /app/server/node_modules ./node_modules
COPY server/src/ ./src/
COPY server/admin.js server/package.json server/production.mjs ./
COPY --from=ui /build/dist /app/client/dist
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["node", "production.mjs"]
CMD []
