import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { paymentProviderSchema } from '@tixflow/shared';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const envBooleanSchema = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === 'boolean') {
      return value;
    }
    return value.toLowerCase() === 'true' || value === '1';
  });

const DEFAULT_DEV_JWT_SECRETS = new Set([
  'dev-jwt-secret-change-in-production-32ch',
  'change-me-in-production-min-32-chars-secret',
]);
const DEFAULT_DEV_QR_SECRETS = new Set([
  'dev-qr-signing-secret-change-in-prod-32ch',
  'change-me-qr-signing-secret-min-32-chars',
]);
const DEFAULT_DEV_SIMULATOR_WEBHOOK_SECRETS = new Set(['dev-simulator-webhook-secret']);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
    DATABASE_URL: z
      .string()
      .min(1)
      .default('postgresql://tixflow:tixflow@localhost:5432/tixflow'),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    JWT_SECRET: z.string().min(16).default('dev-jwt-secret-change-in-production-32ch'),
    QR_SIGNING_SECRET: z
      .string()
      .min(16)
      .default('dev-qr-signing-secret-change-in-prod-32ch'),
    ENABLE_DEMO_AUTH: envBooleanSchema.default(true),
    DEMO_AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(0).default(30),
    COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
    PAYMENT_PROVIDER: paymentProviderSchema.default('simulator'),
    SIMULATOR_WEBHOOK_SECRET: z.string().min(8).default('dev-simulator-webhook-secret'),
    MIDTRANS_SERVER_KEY: z.string().default(''),
    MIDTRANS_CLIENT_KEY: z.string().default(''),
    MIDTRANS_IS_PRODUCTION: envBooleanSchema.default(false),
    SEED_ORGANIZER_EMAIL: z.string().email().default('organizer@tixflow.local'),
    SEED_ORGANIZER_PASSWORD: z.string().min(6).default('organizer123'),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV !== 'production') {
      return;
    }

    const jwtSecret = data.JWT_SECRET.trim();
    if (jwtSecret.length < 32 || DEFAULT_DEV_JWT_SECRETS.has(jwtSecret)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET must be a non-default secret of at least 32 characters in production',
      });
    }

    const qrSecret = data.QR_SIGNING_SECRET.trim();
    if (qrSecret.length < 32 || DEFAULT_DEV_QR_SECRETS.has(qrSecret)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['QR_SIGNING_SECRET'],
        message:
          'QR_SIGNING_SECRET must be a non-default secret of at least 32 characters in production',
      });
    }

    if (data.PAYMENT_PROVIDER === 'simulator') {
      const webhookSecret = data.SIMULATOR_WEBHOOK_SECRET.trim();
      if (webhookSecret.length < 16 || DEFAULT_DEV_SIMULATOR_WEBHOOK_SECRETS.has(webhookSecret)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SIMULATOR_WEBHOOK_SECRET'],
          message:
            'SIMULATOR_WEBHOOK_SECRET must be a non-default secret of at least 16 characters in production',
        });
      }
    }

    if (data.PAYMENT_PROVIDER === 'midtrans' && data.MIDTRANS_SERVER_KEY.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MIDTRANS_SERVER_KEY'],
        message: 'MIDTRANS_SERVER_KEY is required when PAYMENT_PROVIDER is midtrans in production',
      });
    }
  });

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  webOrigin: string;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  qrSigningSecret: string;
  enableDemoAuth: boolean;
  demoAuthRateLimitMax: number;
  cookieSameSite: 'lax' | 'none';
  paymentProvider: 'simulator' | 'midtrans';
  simulatorWebhookSecret: string;
  midtransServerKey: string;
  midtransClientKey: string;
  midtransIsProduction: boolean;
  seedOrganizerEmail: string;
  seedOrganizerPassword: string;
}

export function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
  const normalizedEnv: NodeJS.ProcessEnv = {
    ...env,
    REDIS_URL: env.REDIS_URL || env.KV_URL || env.UPSTASH_REDIS_URL,
  };
  const parsed = envSchema.parse(normalizedEnv);
  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    webOrigin: parsed.WEB_ORIGIN,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    jwtSecret: parsed.JWT_SECRET,
    qrSigningSecret: parsed.QR_SIGNING_SECRET,
    enableDemoAuth: parsed.ENABLE_DEMO_AUTH,
    demoAuthRateLimitMax: parsed.DEMO_AUTH_RATE_LIMIT_MAX,
    cookieSameSite: parsed.COOKIE_SAME_SITE,
    paymentProvider: parsed.PAYMENT_PROVIDER,
    simulatorWebhookSecret: parsed.SIMULATOR_WEBHOOK_SECRET,
    midtransServerKey: parsed.MIDTRANS_SERVER_KEY,
    midtransClientKey: parsed.MIDTRANS_CLIENT_KEY,
    midtransIsProduction: parsed.MIDTRANS_IS_PRODUCTION,
    seedOrganizerEmail: parsed.SEED_ORGANIZER_EMAIL.toLowerCase(),
    seedOrganizerPassword: parsed.SEED_ORGANIZER_PASSWORD,
  };
}

export const config = parseConfig(process.env);
