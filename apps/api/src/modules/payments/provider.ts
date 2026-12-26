import crypto from 'node:crypto';
import type { PaymentProviderName } from '@tixflow/shared';
import type { orders } from '../../db/schema.js';
import type { DbTransaction } from '../orders/types.js';

export type OrderRow = typeof orders.$inferSelect;

export interface CreatePaymentSessionInput {
  orderId: string;
  orderCode: string;
  totalIdr: number;
  contactName: string;
  contactEmail: string;
  expiresAt: Date;
}

export interface PaymentSessionResult {
  paymentRef: string;
  paymentUrl: string;
}

export type WebhookOutcome = 'PAID' | 'FAILED' | 'EXPIRED' | 'IGNORED';

export interface ParsedPaymentWebhook {
  idempotencyKey: string;
  orderCode: string;
  outcome: WebhookOutcome;
  eventType: string;
  amountIdr?: number;
}

export interface PaymentProvider {
  readonly name: PaymentProviderName;
  createSession(input: CreatePaymentSessionInput): Promise<PaymentSessionResult>;
  verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    parsedBody: unknown,
  ): { valid: boolean };
  parseWebhook(parsedBody: unknown): ParsedPaymentWebhook;
}

export type OnOrderPaid = (tx: DbTransaction, order: OrderRow) => Promise<void>;

export class PaymentError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}

export function timingSafeStringEqual(expected: string, received: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return typeof value === 'string' ? value : undefined;
    }
  }
  return undefined;
}
