import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { config, type AppConfig } from './config.js';
import { db, type Database } from './db/index.js';
import { authRoutes } from './modules/auth/routes.js';
import { eventRoutes } from './modules/events/routes.js';
import type { PaymentProviderName } from '@tixflow/shared';
import { orderRoutes } from './modules/orders/routes.js';
import type { OnSeatUpdate } from './modules/orders/types.js';
import type { OnOrderPaid, PaymentProvider } from './modules/payments/provider.js';
import { paymentRoutes } from './modules/payments/routes.js';
import { createSeatPubSub } from './modules/realtime/pubsub.js';
import { sseRoutes } from './modules/realtime/sse-routes.js';
import { ticketRoutes } from './modules/tickets/routes.js';
import { issueTicketsForOrder } from './modules/tickets/service.js';
import { authPlugin } from './plugins/auth.js';
import { createRedisClient } from './redis/index.js';

declare module 'fastify' {
  interface FastifyInstance {
    publishSeatUpdate: OnSeatUpdate;
  }
}

export interface BuildAppOptions {
  db?: Database;
  redis?: Redis;
  config?: AppConfig;
  onSeatUpdate?: OnSeatUpdate;
  onOrderPaid?: OnOrderPaid;
  paymentProviders?: Partial<Record<PaymentProviderName, PaymentProvider>>;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const appConfig = opts.config ?? config;
  const database = opts.db ?? db;
  const ownsRedis = !opts.redis;
  const redis = opts.redis ?? createRedisClient(appConfig.redisUrl);

  const app = Fastify({
    logger: appConfig.nodeEnv !== 'test',
  });

  const seatPubSub = createSeatPubSub(appConfig.redisUrl, redis, app.log);
  const publishSeatUpdate: OnSeatUpdate = async (payload) => {
    await seatPubSub.publish(payload);
  };
  app.decorate('publishSeatUpdate', publishSeatUpdate);

  // Close the dedicated Redis subscriber and any app-owned Redis publisher on shutdown.
  app.addHook('onClose', async () => {
    await seatPubSub.close();
    if (ownsRedis) {
      await redis.quit();
    }
  });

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
  await app.register(sseRoutes, { db: database, pubsub: seatPubSub, config: appConfig });
  await app.register(orderRoutes, {
    db: database,
    redis,
    onSeatUpdate: opts.onSeatUpdate ?? publishSeatUpdate,
  });
  const defaultOnOrderPaid: OnOrderPaid = async (tx, order) => {
    await issueTicketsForOrder(tx, order, appConfig.qrSigningSecret);
  };

  await app.register(paymentRoutes, {
    db: database,
    config: appConfig,
    onSeatUpdate: opts.onSeatUpdate ?? publishSeatUpdate,
    onOrderPaid: opts.onOrderPaid ?? defaultOnOrderPaid,
    paymentProviders: opts.paymentProviders,
  });
  await app.register(ticketRoutes, { db: database, redis, config: appConfig });

  return app;
}
