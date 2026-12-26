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

const envSchema = z.object({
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
  PAYMENT_PROVIDER: paymentProviderSchema.default('simulator'),
  SIMULATOR_WEBHOOK_SECRET: z.string().min(8).default('dev-simulator-webhook-secret'),
  MIDTRANS_SERVER_KEY: z.string().default(''),
  MIDTRANS_CLIENT_KEY: z.string().default(''),
  MIDTRANS_IS_PRODUCTION: envBooleanSchema.default(false),
  SEED_ORGANIZER_EMAIL: z.string().email().default('organizer@tixflow.local'),
  SEED_ORGANIZER_PASSWORD: z.string().min(6).default('organizer123'),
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
  paymentProvider: 'simulator' | 'midtrans';
  simulatorWebhookSecret: string;
  midtransServerKey: string;
  midtransClientKey: string;
  midtransIsProduction: boolean;
  seedOrganizerEmail: string;
  seedOrganizerPassword: string;
}

export function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchema.parse(env);
  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    webOrigin: parsed.WEB_ORIGIN,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    jwtSecret: parsed.JWT_SECRET,
    qrSigningSecret: parsed.QR_SIGNING_SECRET,
    enableDemoAuth: parsed.ENABLE_DEMO_AUTH,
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
