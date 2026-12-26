FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@12.31.0 --activate
WORKDIR /app

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/

RUN pnpm install --frozen-lockfile --filter @tixflow/shared --filter @tixflow/api

COPY packages/shared packages/shared
COPY apps/api apps/api

RUN pnpm --filter @tixflow/shared build && pnpm --filter @tixflow/api build

ENV NODE_ENV=production
ENV PORT=4000
EXPOSE 4000

CMD ["sh", "-c", "pnpm --filter @tixflow/api db:migrate && pnpm --filter @tixflow/api db:seed && node apps/api/dist/server.js"]
