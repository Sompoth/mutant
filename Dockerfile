FROM node:22-bookworm-slim AS build
WORKDIR /workspace
COPY patches/ ./patches/
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN npm install --global "$(node -p "require('./package.json').packageManager.split('+')[0]")" && pnpm fetch --frozen-lockfile
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build

FROM build AS server-bundle
WORKDIR /bundle
COPY patches/ ./patches/
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/server/package.json ./apps/server/
COPY packages/shared/package.json ./packages/shared/
COPY packages/simulation/package.json ./packages/simulation/
COPY packages/game-config/package.json ./packages/game-config/
RUN pnpm --filter @mutant-io/server... install --prod --offline --frozen-lockfile
COPY --from=build /workspace/apps/server/dist/ ./apps/server/dist/
COPY --from=build /workspace/packages/shared/dist/ ./packages/shared/dist/
COPY --from=build /workspace/packages/simulation/dist/ ./packages/simulation/dist/
COPY --from=build /workspace/packages/game-config/dist/ ./packages/game-config/dist/

FROM node:22-bookworm-slim AS server
WORKDIR /app
ENV NODE_ENV=production SERVER_HOST=0.0.0.0 SERVER_PORT=2567
COPY --from=server-bundle --chown=node:node /bundle/ ./
RUN mkdir -p /app/.receipts && chown node:node /app/.receipts
USER node
EXPOSE 2567
CMD ["node", "apps/server/dist/index.js"]

FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS edge
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /workspace/apps/client/dist/ /srv/

FROM nginxinc/nginx-unprivileged:stable-alpine AS client
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/client/dist/ /usr/share/nginx/html/
EXPOSE 8080
