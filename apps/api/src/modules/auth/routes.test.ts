import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inArray } from 'drizzle-orm';
import { parseConfig, config, type AppConfig } from '../../config.js';
import { createDb, createPool, type Database } from '../../db/index.js';
import { runMigrations } from '../../db/migrate.js';
import { seedDatabase } from '../../db/seed.js';
import { users } from '../../db/schema.js';
import { createRedisClient } from '../../redis/index.js';
import { buildApp } from '../../app.js';

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  expect(setCookie).toBeDefined();
  const list = Array.isArray(setCookie) ? setCookie : [setCookie!];
  const tokenCookie = list.find((item) => item.startsWith('tixflow_token='));
  expect(tokenCookie).toBeDefined();
  return tokenCookie!.split(';')[0]!;
}

function getTokenSetCookie(setCookie: string | string[] | undefined): string {
  expect(setCookie).toBeDefined();
  const list = Array.isArray(setCookie) ? setCookie : [setCookie!];
  const tokenCookie = list.find((item) => item.startsWith('tixflow_token='));
  expect(tokenCookie).toBeDefined();
  return tokenCookie!;
}

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...config,
    nodeEnv: 'test',
    enableDemoAuth: true,
    ...overrides,
  };
}

describe('parseConfig production hardening', () => {
  it('rejects default dev secrets when NODE_ENV is production', () => {
    expect(() =>
      parseConfig({
        NODE_ENV: 'production',
      }),
    ).toThrow();
  });

  it('rejects .env.example placeholder secrets when NODE_ENV is production', () => {
    expect(() =>
      parseConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'change-me-in-production-min-32-chars-secret',
        QR_SIGNING_SECRET: 'change-me-qr-signing-secret-min-32-chars',
        SIMULATOR_WEBHOOK_SECRET: 'dev-simulator-webhook-secret',
      }),
    ).toThrow();
  });

  it('rejects short JWT or QR secrets when NODE_ENV is production', () => {
    expect(() =>
      parseConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'short-prod-secret',
        QR_SIGNING_SECRET: 'valid-production-qr-signing-secret-32chars',
        SIMULATOR_WEBHOOK_SECRET: 'valid-production-simulator-secret',
      }),
    ).toThrow();
  });

  it('rejects missing MIDTRANS_SERVER_KEY when PAYMENT_PROVIDER is midtrans in production', () => {
    expect(() =>
      parseConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'valid-production-jwt-secret-min-32-chars-123',
        QR_SIGNING_SECRET: 'valid-production-qr-secret-min-32-chars-456',
        PAYMENT_PROVIDER: 'midtrans',
        MIDTRANS_SERVER_KEY: '',
      }),
    ).toThrow();
  });

  it('accepts strong non-default secrets in production', () => {
    const parsed = parseConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'valid-production-jwt-secret-min-32-chars-123',
      QR_SIGNING_SECRET: 'valid-production-qr-secret-min-32-chars-456',
      SIMULATOR_WEBHOOK_SECRET: 'valid-production-webhook-secret-789',
    });

    expect(parsed.nodeEnv).toBe('production');
    expect(parsed.jwtSecret).toBe('valid-production-jwt-secret-min-32-chars-123');
  });
});

describe('Auth routes, RBAC, and demo auth', () => {
  const pool = createPool(config.databaseUrl);
  const db: Database = createDb(pool);
  const redis = createRedisClient(config.redisUrl);
  const createdUserIds: string[] = [];
  const rateLimitKeys: string[] = [];

  beforeAll(async () => {
    await runMigrations(pool);
    await seedDatabase(db);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (rateLimitKeys.length > 0) {
      await redis.del(...rateLimitKeys);
    }
    await redis.quit();
    await pool.end();
  });

  it('handles register -> me -> logout -> me(401) -> login -> me(200), duplicate(409), wrong password(401)', async () => {
    const app = await buildApp({ db, redis, config: makeTestConfig() });
    await app.ready();

    const uniqueSuffix = crypto.randomUUID().slice(0, 8);
    const email = `buyer-${uniqueSuffix}@test.tixflow.local`;
    const password = 'strongPassword123!';
    rateLimitKeys.push(`rl:auth:login:127.0.0.1:${email}`);

    const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
    expect(healthRes.statusCode).toBe(200);

    const registerRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        name: 'Test Buyer',
        email,
        password,
      },
    });
    expect(registerRes.statusCode).toBe(201);
    const registered = registerRes.json<{
      user: { id: string; email: string; name: string; role: string; isEphemeral: boolean };
    }>();
    expect(registered.user.email).toBe(email);
    expect(registered.user.role).toBe('BUYER');
    expect(registered.user.isEphemeral).toBe(false);
    expect(registered.user).not.toHaveProperty('passwordHash');
    createdUserIds.push(registered.user.id);

    const rawSetCookie = getTokenSetCookie(registerRes.headers['set-cookie']);
    expect(rawSetCookie.toLowerCase()).toContain('httponly');
    expect(rawSetCookie.toLowerCase()).toContain('samesite=lax');
    const cookie = extractCookieHeader(registerRes.headers['set-cookie']);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.id).toBe(registered.user.id);

    const duplicateRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        name: 'Duplicate Buyer',
        email,
        password,
      },
    });
    expect(duplicateRes.statusCode).toBe(409);

    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(logoutRes.json()).toEqual({ ok: true });
    const clearedCookie = getTokenSetCookie(logoutRes.headers['set-cookie']);
    expect(clearedCookie).toMatch(/tixflow_token=;/);

    const meAfterLogoutRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
    });
    expect(meAfterLogoutRes.statusCode).toBe(401);

    const wrongPwRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'wrong-password' },
    });
    expect(wrongPwRes.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password },
    });
    expect(loginRes.statusCode).toBe(200);
    const loginCookie = extractCookieHeader(loginRes.headers['set-cookie']);

    const meAfterLoginRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: loginCookie },
    });
    expect(meAfterLoginRes.statusCode).toBe(200);
    expect(meAfterLoginRes.json().user.id).toBe(registered.user.id);

    await app.close();
  });

  it('rate limits repeated login attempts via Redis', async () => {
    const app = await buildApp({ db, redis, config: makeTestConfig() });
    await app.ready();

    const email = `ratelimit-${crypto.randomUUID().slice(0, 8)}@test.tixflow.local`;
    rateLimitKeys.push(`rl:auth:login:127.0.0.1:${email}`);

    for (let i = 0; i < 10; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: 'bad-password' },
      });
      expect(res.statusCode).toBe(401);
    }

    const blockedRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'bad-password' },
    });
    expect(blockedRes.statusCode).toBe(429);

    await app.close();
  });

  it('creates distinct ephemeral BUYER users on repeated POST /api/auth/demo/buyer calls', async () => {
    const app = await buildApp({ db, redis, config: makeTestConfig({ enableDemoAuth: true }) });
    await app.ready();

    const first = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });
    const second = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);

    const firstUser = first.json<{
      user: { id: string; email: string; role: string; isEphemeral: boolean };
    }>().user;
    const secondUser = second.json<{
      user: { id: string; email: string; role: string; isEphemeral: boolean };
    }>().user;

    createdUserIds.push(firstUser.id, secondUser.id);

    expect(firstUser.id).not.toBe(secondUser.id);
    expect(firstUser.role).toBe('BUYER');
    expect(secondUser.role).toBe('BUYER');
    expect(firstUser.isEphemeral).toBe(true);
    expect(secondUser.isEphemeral).toBe(true);
    expect(firstUser.email).toMatch(/^demo-buyer-.+@demo\.tixflow\.local$/);
    expect(secondUser.email).toMatch(/^demo-buyer-.+@demo\.tixflow\.local$/);

    const firstCookie = extractCookieHeader(first.headers['set-cookie']);
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: firstCookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.id).toBe(firstUser.id);

    await app.close();
  });

  it('logs into seeded organizer via POST /api/auth/demo/organizer', async () => {
    const app = await buildApp({ db, redis, config: makeTestConfig({ enableDemoAuth: true }) });
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/auth/demo/organizer' });
    expect(res.statusCode).toBe(200);

    const user = res.json<{
      user: { id: string; email: string; role: string; isEphemeral: boolean };
    }>().user;
    expect(user.role).toBe('ORGANIZER');
    expect(user.email).toBe(config.seedOrganizerEmail);
    expect(user.isEphemeral).toBe(false);

    const cookie = extractCookieHeader(res.headers['set-cookie']);
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.role).toBe('ORGANIZER');

    await app.close();
  });

  it('returns 403 on both demo endpoints when ENABLE_DEMO_AUTH is false', async () => {
    const app = await buildApp({ db, redis, config: makeTestConfig({ enableDemoAuth: false }) });
    await app.ready();

    const buyerRes = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });
    const organizerRes = await app.inject({ method: 'POST', url: '/api/auth/demo/organizer' });

    expect(buyerRes.statusCode).toBe(403);
    expect(organizerRes.statusCode).toBe(403);

    await app.close();
  });

  it('enforces requireRole("ORGANIZER") on protected routes', async () => {
    const app = await buildApp({ db, redis, config: makeTestConfig({ enableDemoAuth: true }) });
    app.get(
      '/api/test/organizer-only',
      { preHandler: [app.requireRole('ORGANIZER')] },
      async (request) => ({ ok: true, userId: request.user?.id }),
    );
    await app.ready();

    const unauthRes = await app.inject({ method: 'GET', url: '/api/test/organizer-only' });
    expect(unauthRes.statusCode).toBe(401);

    const buyerAuth = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });
    expect(buyerAuth.statusCode).toBe(201);
    createdUserIds.push(buyerAuth.json<{ user: { id: string } }>().user.id);
    const buyerCookie = extractCookieHeader(buyerAuth.headers['set-cookie']);

    const buyerRes = await app.inject({
      method: 'GET',
      url: '/api/test/organizer-only',
      headers: { cookie: buyerCookie },
    });
    expect(buyerRes.statusCode).toBe(403);

    const orgAuth = await app.inject({ method: 'POST', url: '/api/auth/demo/organizer' });
    expect(orgAuth.statusCode).toBe(200);
    const orgCookie = extractCookieHeader(orgAuth.headers['set-cookie']);

    const orgRes = await app.inject({
      method: 'GET',
      url: '/api/test/organizer-only',
      headers: { cookie: orgCookie },
    });
    expect(orgRes.statusCode).toBe(200);
    expect(orgRes.json().ok).toBe(true);

    await app.close();
  });

  it('sets SameSite=None and Secure cookie attributes when cookieSameSite is none', async () => {
    const app = await buildApp({
      db,
      redis,
      config: makeTestConfig({ enableDemoAuth: true, cookieSameSite: 'none', demoAuthRateLimitMax: 0 }),
    });
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });
    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json<{ user: { id: string } }>().user.id);

    const setCookie = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie'].join('; ')
      : String(res.headers['set-cookie'] ?? '');
    expect(setCookie).toMatch(/SameSite=None/i);
    expect(setCookie).toMatch(/;\s*Secure/i);

    await app.close();
  });

  it('rate limits demo auth endpoints when demoAuthRateLimitMax is exceeded', async () => {
    await redis.del('rl:auth:demo:127.0.0.1');
    const app = await buildApp({
      db,
      redis,
      config: makeTestConfig({ enableDemoAuth: true, demoAuthRateLimitMax: 2 }),
    });
    await app.ready();

    const r1 = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });
    expect(r1.statusCode).toBe(201);
    createdUserIds.push(r1.json<{ user: { id: string } }>().user.id);

    const r2 = await app.inject({ method: 'POST', url: '/api/auth/demo/organizer' });
    expect(r2.statusCode).toBe(200);

    const r3 = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });
    expect(r3.statusCode).toBe(429);
    expect(r3.headers['retry-after']).toBeDefined();

    await redis.del('rl:auth:demo:127.0.0.1');
    await app.close();
  });
});
