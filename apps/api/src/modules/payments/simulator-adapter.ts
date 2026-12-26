import crypto from 'node:crypto';
import { z } from 'zod';
import {
  PaymentError,
  getHeaderValue,
  timingSafeStringEqual,
  type CreatePaymentSessionInput,
  type ParsedPaymentWebhook,
  type PaymentProvider,
  type PaymentSessionResult,
} from './provider.js';

export interface SimulatorPaymentAdapterOptions {
  webhookSecret: string;
  webOrigin: string;
}

const simulatorWebhookSchema = z.object({
  provider_event_id: z.string().trim().min(1).max(255),
  order_code: z.string().trim().min(1).max(32),
  event_type: z.string().trim().min(1).max(64),
  outcome: z.enum(['PAID', 'FAILED', 'EXPIRED']),
});

export class SimulatorPaymentAdapter implements PaymentProvider {
  public readonly name = 'simulator' as const;
  private readonly webhookSecret: string;
  private readonly webOrigin: string;

  constructor(opts: SimulatorPaymentAdapterOptions) {
    this.webhookSecret = opts.webhookSecret;
    this.webOrigin = opts.webOrigin.replace(/\/+$/, '');
  }

  public signPayload(rawBody: string): string {
    return crypto.createHmac('sha256', this.webhookSecret).update(rawBody, 'utf8').digest('hex');
  }

  public async createSession(input: CreatePaymentSessionInput): Promise<PaymentSessionResult> {
    const paymentRef = `SIM-${input.orderCode}`;
    return {
      paymentRef,
      paymentUrl: `${this.webOrigin}/mock-pay/${paymentRef}`,
    };
  }

  public verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
  ): { valid: boolean } {
    if (!this.webhookSecret) {
      return { valid: false };
    }
    const received = getHeaderValue(headers, 'x-simulator-signature');
    if (!received) {
      return { valid: false };
    }
    const expected = this.signPayload(rawBody);
    return { valid: timingSafeStringEqual(expected, received.trim().toLowerCase()) };
  }

  public parseWebhook(parsedBody: unknown): ParsedPaymentWebhook {
    const parsed = simulatorWebhookSchema.safeParse(parsedBody);
    if (!parsed.success) {
      throw new PaymentError(400, 'INVALID_WEBHOOK_PAYLOAD', 'Invalid simulator webhook payload');
    }
    return {
      idempotencyKey: parsed.data.provider_event_id,
      orderCode: parsed.data.order_code,
      outcome: parsed.data.outcome,
      eventType: parsed.data.event_type,
    };
  }
}
