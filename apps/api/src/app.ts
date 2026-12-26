import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { config, type AppConfig } from './config.js';
import { db, type Database } from './db/index.js';
import { authRoutes } from './modules/auth/routes.js';
import { eventRoutes } from './modules/events/routes.js';
import { orderRoutes } from './modules/orders/routes.js';
import type { OnSeatUpdate } from './modules/orders/types.js';
import { authPlugin } from './plugins/auth.js';
import { createRedisClient } from './redis/index.js';

export interface BuildAppOptions {
  db?: Database;
  redis?: Redis;
  config?: AppConfig;
  onSeatUpdate?: OnSeatUpdate;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const appConfig = opts.config ?? config;
  const database = opts.db ?? db;
  const ownsRedis = !opts.redis;
  const redis = opts.redis ?? createRedisClient(appConfig.redisUrl);

  const app = Fastify({
    logger: appConfig.nodeEnv !== 'test',
  });

  // Only close Redis connections created inside buildApp so callers retain lifecycle control.
  if (ownsRedis) {
    app.addHook('onClose', async () => {
      await redis.quit();
    });
  }

  await app.register(cors, {
    origin: appConfig.webOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  await app.register(cookie);
  await app.register(authPlugin, { config: appConfig });

  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'tixflow-api',
  }));

  await app.register(authRoutes, { db: database, redis, config: appConfig });
  await app.register(eventRoutes, { db: database });
  await app.register(orderRoutes, {
    db: database,
    redis,
    onSeatUpdate: opts.onSeatUpdate,
  });

  return app;
}
