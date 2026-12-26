import crypto from 'node:crypto';
import { z } from 'zod';
import {
  PaymentError,
  timingSafeStringEqual,
  type CreatePaymentSessionInput,
  type ParsedPaymentWebhook,
  type PaymentProvider,
  type PaymentSessionResult,
  type WebhookOutcome,
} from './provider.js';

export interface MidtransSnapAdapterOptions {
  serverKey: string;
  isProduction?: boolean;
  fetchFn?: typeof fetch;
}

const midtransWebhookSchema = z.object({
  order_id: z.string().trim().min(1).max(64),
  status_code: z.string().trim().min(1).max(16),
  gross_amount: z.string().trim().min(1).max(32),
  transaction_id: z.string().trim().min(1).max(128).optional(),
  transaction_status: z.string().trim().min(1).max(64),
  fraud_status: z.string().trim().min(1).max(64).optional(),
  signature_key: z.string().trim().min(1).max(256),
});

const midtransSessionResponseSchema = z.object({
  token: z.string().trim().min(1),
  redirect_url: z.string().url(),
});

function parseGrossAmountIdr(raw: string): number | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) {
    return null;
  }
  const fraction = match[2];
  if (fraction && !/^0+$/.test(fraction)) {
    return null;
  }
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

export class MidtransSnapAdapter implements PaymentProvider {
  public readonly name = 'midtrans' as const;
  private readonly serverKey: string;
  private readonly snapUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: MidtransSnapAdapterOptions) {
    this.serverKey = opts.serverKey;
    this.snapUrl = opts.isProduction
      ? 'https://app.midtrans.com/snap/v1/transactions'
      : 'https://app.sandbox.midtrans.com/snap/v1/transactions';
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
  }

  public async createSession(input: CreatePaymentSessionInput): Promise<PaymentSessionResult> {
    if (!this.serverKey) {
      throw new PaymentError(500, 'PAYMENT_CONFIG_ERROR', 'Midtrans server key is not configured');
    }

    // Midtrans requires a positive integer duration for custom_expiry.
    const remainingMs = input.expiresAt.getTime() - Date.now();
    const durationMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
    const authHeader = `Basic ${Buffer.from(`${this.serverKey}:`).toString('base64')}`;

    const response = await this.fetchFn(this.snapUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({
        transaction_details: {
          order_id: input.orderCode,
          gross_amount: input.totalIdr,
        },
        customer_details: {
          first_name: input.contactName,
          email: input.contactEmail,
        },
        custom_expiry: {
          duration: durationMinutes,
          unit: 'minute',
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      throw new PaymentError(
        502,
        'PAYMENT_PROVIDER_ERROR',
        `Midtrans Snap session creation failed with status ${response.status}`,
      );
    }

    const parsed = midtransSessionResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new PaymentError(
        502,
        'PAYMENT_PROVIDER_ERROR',
        'Midtrans Snap returned an unexpected response payload',
      );
    }

    return {
      paymentRef: parsed.data.token,
      paymentUrl: parsed.data.redirect_url,
    };
  }

  public verifyWebhook(
    _headers: Record<string, string | string[] | undefined>,
    _rawBody: string,
    parsedBody: unknown,
  ): { valid: boolean } {
    if (!this.serverKey || !parsedBody || typeof parsedBody !== 'object') {
      return { valid: false };
    }
    const body = parsedBody as Record<string, unknown>;
    if (
      typeof body.order_id !== 'string' ||
      typeof body.status_code !== 'string' ||
      typeof body.gross_amount !== 'string' ||
      typeof body.signature_key !== 'string'
    ) {
      return { valid: false };
    }

    const expected = crypto
      .createHash('sha512')
      .update(`${body.order_id}${body.status_code}${body.gross_amount}${this.serverKey}`, 'utf8')
      .digest('hex');

    return { valid: timingSafeStringEqual(expected, body.signature_key.trim().toLowerCase()) };
  }

  public parseWebhook(parsedBody: unknown): ParsedPaymentWebhook {
    const parsed = midtransWebhookSchema.safeParse(parsedBody);
    if (!parsed.success) {
      throw new PaymentError(400, 'INVALID_WEBHOOK_PAYLOAD', 'Invalid Midtrans webhook payload');
    }

    const data = parsed.data;
    const status = data.transaction_status.toLowerCase();
    const fraud = data.fraud_status?.toLowerCase();
    let outcome: WebhookOutcome;

    if (status === 'settlement') {
      outcome = 'PAID';
    } else if (status === 'capture') {
      if (fraud === 'challenge') {
        outcome = 'IGNORED';
      } else if (fraud === 'deny') {
        outcome = 'FAILED';
      } else {
        outcome = 'PAID';
      }
    } else if (status === 'expire') {
      outcome = 'EXPIRED';
    } else if (status === 'deny' || status === 'cancel' || status === 'failure') {
      outcome = 'FAILED';
    } else if (status === 'pending') {
      outcome = 'IGNORED';
    } else {
      throw new PaymentError(
        400,
        'UNSUPPORTED_TRANSACTION_STATUS',
        `Unsupported Midtrans transaction_status "${data.transaction_status}"`,
      );
    }

    const amountIdr = parseGrossAmountIdr(data.gross_amount);
    if (amountIdr === null) {
      throw new PaymentError(
        400,
        'INVALID_GROSS_AMOUNT',
        `Invalid Midtrans gross_amount "${data.gross_amount}"`,
      );
    }

    // Include fraud_status on capture events so follow-up accept/deny updates are not deduped.
    const statusSegment =
      status === 'capture' && data.fraud_status
        ? `${data.transaction_status}:${data.fraud_status}`
        : data.transaction_status;
    const idempotencyKey = data.transaction_id
      ? `${data.transaction_id}:${statusSegment}`
      : `${data.order_id}:${statusSegment}:${data.status_code}`;

    return {
      idempotencyKey,
      orderCode: data.order_id,
      outcome,
      eventType: data.transaction_status,
      amountIdr,
    };
  }
}
