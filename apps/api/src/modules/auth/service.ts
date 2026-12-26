import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { and, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { LoginInput, RegisterInput } from '@tixflow/shared';
import type { Database } from '../../db/index.js';
import { users } from '../../db/schema.js';
import type { AuthUser } from '../../plugins/auth.js';

const LOGIN_RATE_LIMIT_MAX = 10;
const LOGIN_RATE_LIMIT_WINDOW_SECONDS = 60;
const BCRYPT_ROUNDS = 10;

// Atomically increments the counter and sets expiry on first hit to avoid TTL-less keys.
const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return { current, ttl }
`;

let dummyPasswordHashPromise: Promise<string> | null = null;

function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = bcrypt.hash(crypto.randomBytes(24).toString('hex'), BCRYPT_ROUNDS);
  }
  return dummyPasswordHashPromise;
}

export class AuthError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string') {
    return direct;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') {
      return causeCode;
    }
  }
  return undefined;
}

function toPublicUser(row: typeof users.$inferSelect): AuthUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    isEphemeral: row.isEphemeral,
  };
}

async function enforceLoginRateLimit(redis: Redis, ip: string, email: string): Promise<void> {
  const key = `rl:auth:login:${ip}:${email}`;
  let result: [number | string, number | string];
  try {
    result = (await redis.eval(
      RATE_LIMIT_LUA,
      1,
      key,
      LOGIN_RATE_LIMIT_WINDOW_SECONDS,
    )) as [number | string, number | string];
  } catch {
    return;
  }

  const count = Number(result[0]);
  const ttl = Number(result[1]);
  if (count > LOGIN_RATE_LIMIT_MAX) {
    const retryAfter = ttl > 0 ? ttl : LOGIN_RATE_LIMIT_WINDOW_SECONDS;
    throw new AuthError(429, 'Too many login attempts. Please try again later.', retryAfter);
  }
}

export async function registerBuyer(db: Database, input: RegisterInput): Promise<AuthUser> {
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  try {
    const [created] = await db
      .insert(users)
      .values({
        name: input.name,
        email: input.email,
        passwordHash,
        role: 'BUYER',
        isEphemeral: false,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create user');
    }
    return toPublicUser(created);
  } catch (error) {
    if (extractPgErrorCode(error) === '23505') {
      throw new AuthError(409, 'Email is already registered');
    }
    throw error;
  }
}

export async function loginWithPassword(
  db: Database,
  redis: Redis,
  ip: string,
  input: LoginInput,
): Promise<AuthUser> {
  await enforceLoginRateLimit(redis, ip, input.email);

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, input.email))
    .limit(1);

  // Run bcrypt even when the email is unknown to keep response timing consistent.
  const hashToCompare = user ? user.passwordHash : await getDummyPasswordHash();
  const isValid = await bcrypt.compare(input.password, hashToCompare);
  if (!user || !isValid) {
    throw new AuthError(401, 'Invalid email or password');
  }

  return toPublicUser(user);
}

export async function getUserById(db: Database, id: string): Promise<AuthUser | null> {
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return user ? toPublicUser(user) : null;
}

export async function enforceDemoAuthRateLimit(
  redis: Redis,
  ip: string,
  maxAttempts: number,
): Promise<void> {
  if (maxAttempts <= 0) {
    return;
  }
  const key = `rl:auth:demo:${ip || 'unknown'}`;
  let result: [number | string, number | string];
  try {
    result = (await redis.eval(
      RATE_LIMIT_LUA,
      1,
      key,
      LOGIN_RATE_LIMIT_WINDOW_SECONDS,
    )) as [number | string, number | string];
  } catch {
    return;
  }

  const count = Number(result[0]);
  const ttl = Number(result[1]);
  if (count > maxAttempts) {
    throw new AuthError(
      429,
      'Too many demo authentication requests. Please try again later.',
      ttl > 0 ? ttl : LOGIN_RATE_LIMIT_WINDOW_SECONDS,
    );
  }
}

export async function createDemoBuyer(db: Database): Promise<AuthUser> {
  const suffix = crypto.randomUUID();
  const passwordHash = await getDummyPasswordHash();

  const [created] = await db
    .insert(users)
    .values({
      name: `Demo Buyer ${suffix.slice(0, 6).toUpperCase()}`,
      email: `demo-buyer-${suffix}@demo.tixflow.local`,
      passwordHash,
      role: 'BUYER',
      isEphemeral: true,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to create demo buyer');
  }
  return toPublicUser(created);
}

export async function getDemoOrganizer(
  db: Database,
  organizerEmail: string,
): Promise<AuthUser> {
  const [organizer] = await db
    .select()
    .from(users)
    .where(and(eq(users.email, organizerEmail.toLowerCase()), eq(users.role, 'ORGANIZER')))
    .limit(1);

  if (!organizer) {
    throw new AuthError(404, 'Demo organizer account not found. Run database seed first.');
  }
  return toPublicUser(organizer);
}
