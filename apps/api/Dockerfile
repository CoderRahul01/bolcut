FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates fonts-noto-core fontconfig \
    && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@10.30.0 --activate

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/editing-engine/package.json ./packages/editing-engine/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN pnpm --filter @bolcut/api... install --frozen-lockfile

COPY packages/shared ./packages/shared
COPY packages/editing-engine ./packages/editing-engine
COPY apps/api ./apps/api

RUN pnpm --filter @bolcut/api... build

RUN mkdir -p /data/db /data/originals /data/previews /data/exports /data/tmp

ENV NODE_ENV=production
ENV API_HOST=0.0.0.0
ENV API_PORT=4000
ENV DATA_DIR=/data

EXPOSE 4000

CMD ["node", "apps/api/dist/index.js"]
