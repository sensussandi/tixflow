import crypto from 'node:crypto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Excludes ambiguous characters (0, O, 1, I) and has length 32 for unbiased byte masking.
const TICKET_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface QrPayloadInput {
  ticketId: string;
  eventId: string;
}

export interface SignedQrPayload {
  qrPayload: string;
  qrSignature: string;
}

export interface VerifiedQrPayload {
  valid: boolean;
  ticketId?: string;
  eventId?: string;
}

function computeSignature(ticketId: string, eventId: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${ticketId}.${eventId}`, 'utf8')
    .digest('base64url');
}

function timingSafeEqualUtf8(expected: string, received: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export function generateTicketCode(): string {
  const bytes = crypto.randomBytes(8);
  let chars = '';
  for (let i = 0; i < 8; i++) {
    chars += TICKET_CODE_ALPHABET[bytes[i]! & 31];
  }
  return `TIX-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

export function normalizeTicketCode(code: string): string {
  return code.trim().toUpperCase();
}

export function reconstructQrPayload(
  ticketId: string,
  eventId: string,
  qrSignature: string,
): string {
  return `${ticketId}.${eventId}.${qrSignature}`;
}

export function signQrPayload(input: QrPayloadInput, secret: string): SignedQrPayload {
  const qrSignature = computeSignature(input.ticketId, input.eventId, secret);
  return {
    qrPayload: reconstructQrPayload(input.ticketId, input.eventId, qrSignature),
    qrSignature,
  };
}

export function verifyQrPayload(qrPayload: string, secret: string): VerifiedQrPayload {
  if (typeof qrPayload !== 'string' || qrPayload.length === 0) {
    return { valid: false };
  }

  const parts = qrPayload.split('.');
  if (parts.length !== 3) {
    return { valid: false };
  }

  const [ticketId, eventId, signature] = parts;
  if (!ticketId || !eventId || !signature) {
    return { valid: false };
  }
  if (!UUID_REGEX.test(ticketId) || !UUID_REGEX.test(eventId)) {
    return { valid: false };
  }

  const expected = computeSignature(ticketId, eventId, secret);
  if (!timingSafeEqualUtf8(expected, signature)) {
    return { valid: false };
  }

  return {
    valid: true,
    ticketId,
    eventId,
  };
}
