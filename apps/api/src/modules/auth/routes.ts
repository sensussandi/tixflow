import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Redis } from 'ioredis';
import { loginSchema, registerSchema } from '@tixflow/shared';
import type { AppConfig } from '../../config.js';
import type { Database } from '../../db/index.js';
import {
  AUTH_COOKIE_NAME,
  getAuthCookieOptions,
  getClearAuthCookieOptions,
  signAuthToken,
  type AuthUser,
} from '../../plugins/auth.js';
import {
  AuthError,
  createDemoBuyer,
  enforceDemoAuthRateLimit,
  getDemoOrganizer,
  getUserById,
  loginWithPassword,
  registerBuyer,
} from './service.js';

export interface AuthRoutesOptions {
  db: Database;
  redis: Redis;
  config: AppConfig;
}

async function setAuthCookie(
  reply: FastifyReply,
  user: AuthUser,
  appConfig: AppConfig,
): Promise<void> {
  const token = await signAuthToken(user, appConfig);
  reply.setCookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions(appConfig));
}

function handleAuthError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof AuthError) {
    if (error.retryAfterSeconds !== undefined) {
      reply.header('Retry-After', String(error.retryAfterSeconds));
    }
    return reply.code(error.statusCode).send({ error: error.message });
  }
  throw error;
}

export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (fastify, opts) => {
  const { db, redis, config: appConfig } = opts;

  fastify.post('/api/auth/register', async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    try {
      const user = await registerBuyer(db, parsed.data);
      await setAuthCookie(reply, user, appConfig);
      return reply.code(201).send({ user });
    } catch (error) {
      return handleAuthError(reply, error);
    }
  });

  fastify.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    try {
      const user = await loginWithPassword(db, redis, request.ip, parsed.data);
      await setAuthCookie(reply, user, appConfig);
      return reply.code(200).send({ user });
    } catch (error) {
      return handleAuthError(reply, error);
    }
  });

  fastify.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(AUTH_COOKIE_NAME, getClearAuthCookieOptions(appConfig));
    return reply.code(200).send({ ok: true });
  });

  fastify.get('/api/auth/me', { preHandler: [fastify.requireAuth] }, async (request, reply) => {
    const user = await getUserById(db, request.user!.id);
    if (!user) {
      reply.clearCookie(AUTH_COOKIE_NAME, getClearAuthCookieOptions(appConfig));
      return reply.code(401).send({ error: 'Authentication required' });
    }
    return reply.code(200).send({ user });
  });

  fastify.post('/api/auth/demo/buyer', async (request, reply) => {
    if (!appConfig.enableDemoAuth) {
      return reply.code(403).send({ error: 'Demo authentication is disabled' });
    }

    try {
      await enforceDemoAuthRateLimit(redis, request.ip, appConfig.demoAuthRateLimitMax);
      const user = await createDemoBuyer(db);
      await setAuthCookie(reply, user, appConfig);
      return reply.code(201).send({ user });
    } catch (error) {
      return handleAuthError(reply, error);
    }
  });

  fastify.post('/api/auth/demo/organizer', async (request, reply) => {
    if (!appConfig.enableDemoAuth) {
      return reply.code(403).send({ error: 'Demo authentication is disabled' });
    }

    try {
      await enforceDemoAuthRateLimit(redis, request.ip, appConfig.demoAuthRateLimitMax);
      const user = await getDemoOrganizer(db, appConfig.seedOrganizerEmail);
      await setAuthCookie(reply, user, appConfig);
      return reply.code(200).send({ user });
    } catch (error) {
      return handleAuthError(reply, error);
    }
  });
};
