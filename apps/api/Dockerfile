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
ENV PORT=7860
EXPOSE 7860

CMD ["sh", "-c", "node apps/api/dist/db/migrate.js && node apps/api/dist/db/seed.js && node apps/api/dist/server.js"]
