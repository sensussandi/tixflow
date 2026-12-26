import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import fp from 'fastify-plugin';
import { SignJWT, jwtVerify } from 'jose';
import type { UserRole } from '@tixflow/shared';
import type { AppConfig } from '../config.js';

export const AUTH_COOKIE_NAME = 'tixflow_token';
export const AUTH_TOKEN_TTL_SECONDS = 60 * 60 * 24;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isEphemeral: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
  interface FastifyInstance {
    requireAuth: preHandlerAsyncHookHandler;
    requireRole: (role: UserRole) => preHandlerAsyncHookHandler;
  }
}

export interface AuthPluginOptions {
  config: AppConfig;
}

function getSecretKey(appConfig: AppConfig): Uint8Array {
  return new TextEncoder().encode(appConfig.jwtSecret);
}

export function getAuthCookieOptions(appConfig: AppConfig) {
  return {
    httpOnly: true,
    secure: appConfig.nodeEnv === 'production' || appConfig.cookieSameSite === 'none',
    sameSite: appConfig.cookieSameSite,
    path: '/',
    maxAge: AUTH_TOKEN_TTL_SECONDS,
  };
}

export function getClearAuthCookieOptions(appConfig: AppConfig) {
  return {
    httpOnly: true,
    secure: appConfig.nodeEnv === 'production' || appConfig.cookieSameSite === 'none',
    sameSite: appConfig.cookieSameSite,
    path: '/',
  };
}

export async function signAuthToken(user: AuthUser, appConfig: AppConfig): Promise<string> {
  return new SignJWT({
    email: user.email,
    name: user.name,
    role: user.role,
    isEphemeral: user.isEphemeral,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${AUTH_TOKEN_TTL_SECONDS}s`)
    .sign(getSecretKey(appConfig));
}

export async function verifyAuthToken(
  token: string,
  appConfig: AppConfig,
): Promise<AuthUser | null> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey(appConfig), {
      algorithms: ['HS256'],
    });
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.name !== 'string' ||
      (payload.role !== 'BUYER' && payload.role !== 'ORGANIZER') ||
      typeof payload.isEphemeral !== 'boolean'
    ) {
      return null;
    }
    return {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
      role: payload.role,
      isEphemeral: payload.isEphemeral,
    };
  } catch {
    return null;
  }
}

const authPluginImpl: FastifyPluginAsync<AuthPluginOptions> = async (fastify, opts) => {
  fastify.decorateRequest('user', null);

  fastify.addHook('onRequest', async (request) => {
    const token = request.cookies?.[AUTH_COOKIE_NAME];
    if (!token) {
      request.user = null;
      return;
    }
    request.user = await verifyAuthToken(token, opts.config);
  });

  const requireAuth: preHandlerAsyncHookHandler = async (request, reply) => {
    if (!request.user) {
      return reply.code(401).send({ error: 'Authentication required' });
    }
  };

  const requireRole = (role: UserRole): preHandlerAsyncHookHandler => {
    return async (request, reply) => {
      if (!request.user) {
        return reply.code(401).send({ error: 'Authentication required' });
      }
      if (request.user.role !== role) {
        return reply.code(403).send({ error: 'Forbidden' });
      }
    };
  };

  fastify.decorate('requireAuth', requireAuth);
  fastify.decorate('requireRole', requireRole);
};

export const authPlugin = fp(authPluginImpl, {
  name: 'tixflow-auth',
});
