import crypto from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { CheckInVerifyInput, TicketStatus } from '@tixflow/shared';
import type { Database } from '../../db/index.js';
import { events, orderItems, orders, seats, tickets, ticketTiers } from '../../db/schema.js';
import type { DbTransaction } from '../orders/types.js';
import type { OrderRow } from '../payments/provider.js';
import {
  generateTicketCode,
  normalizeTicketCode,
  reconstructQrPayload,
  signQrPayload,
  verifyQrPayload,
} from './qr.js';

export type TicketRow = typeof tickets.$inferSelect;

const CHECKIN_RATE_LIMIT_MAX = 60;
const CHECKIN_RATE_LIMIT_WINDOW_SECONDS = 60;
const MAX_TICKET_CODE_ATTEMPTS = 5;

const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return { current, ttl }
`;

export class TicketError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'TicketError';
  }
}

export interface UserTicketItem {
  id: string;
  orderId: string;
  orderCode: string;
  eventId: string;
  event: {
    title: string;
    slug: string;
    venueName: string;
    city: string;
    startAt: string;
    bannerUrl: string;
  };
  tier: {
    name: string;
    type: 'QUOTA' | 'SEATED';
  };
  seat: {
    section: string;
    rowLabel: string;
    seatNumber: number;
  } | null;
  seatLabel: string | null;
  ticketCode: string;
  qrPayload: string;
  ownerName: string;
  ownerEmail: string;
  status: TicketStatus;
  checkedInAt: string | null;
  cancelledAt: string | null;
}

export interface SerializedTicket {
  id: string;
  orderId: string;
  eventId: string;
  tierId: string;
  seatId: string | null;
  ownerName: string;
  ownerEmail: string;
  ticketCode: string;
  status: TicketStatus;
  checkedInAt: string | null;
  checkedInBy: string | null;
  cancelledAt: string | null;
}

export interface CheckInTicketSummary {
  id: string;
  ticketCode: string;
  ownerName: string;
  ownerEmail: string;
  tierName: string;
  seatLabel: string | null;
  checkedInAt: string | null;
  cancelledAt?: string | null;
}

export type CheckInVerifyResult =
  | {
      statusCode: 200;
      body: {
        status: 'SUCCESS';
        ticket: CheckInTicketSummary;
      };
    }
  | {
      statusCode: 409;
      body: {
        status: 'ALREADY_USED';
        checkedInAt: string | null;
        ticket: CheckInTicketSummary;
      };
    }
  | {
      statusCode: 400;
      body: {
        status: 'CANCELLED';
        ticket: CheckInTicketSummary;
      };
    }
  | {
      statusCode: 400;
      body: {
        status: 'INVALID';
        message: string;
      };
    };

function formatSeatLabel(rowLabel: string | null, seatNumber: number | null): string | null {
  if (!rowLabel || seatNumber === null) {
    return null;
  }
  return `${rowLabel}-${String(seatNumber).padStart(2, '0')}`;
}

function serializeTicket(row: TicketRow): SerializedTicket {
  return {
    id: row.id,
    orderId: row.orderId,
    eventId: row.eventId,
    tierId: row.tierId,
    seatId: row.seatId,
    ownerName: row.ownerName,
    ownerEmail: row.ownerEmail,
    ticketCode: row.ticketCode,
    status: row.status,
    checkedInAt: row.checkedInAt ? row.checkedInAt.toISOString() : null,
    checkedInBy: row.checkedInBy,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
  };
}

async function enforceCheckInRateLimit(redis: Redis, ip: string, staffId: string): Promise<void> {
  const key = `rl:checkin:verify:${ip}:${staffId}`;
  let result: [number | string, number | string];
  try {
    result = (await redis.eval(
      RATE_LIMIT_LUA,
      1,
      key,
      CHECKIN_RATE_LIMIT_WINDOW_SECONDS,
    )) as [number | string, number | string];
  } catch {
    return;
  }

  const count = Number(result[0]);
  const ttl = Number(result[1]);
  if (count > CHECKIN_RATE_LIMIT_MAX) {
    const retryAfter = ttl > 0 ? ttl : CHECKIN_RATE_LIMIT_WINDOW_SECONDS;
    throw new TicketError(
      429,
      'RATE_LIMITED',
      'Too many check-in attempts. Please try again shortly.',
      retryAfter,
    );
  }
}

export async function issueTicketsForOrder(
  tx: DbTransaction,
  order: OrderRow,
  qrSigningSecret: string,
): Promise<TicketRow[]> {
  const items = await tx
    .select({
      tierId: orderItems.tierId,
      seatId: orderItems.seatId,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(orderItems.id));

  const issued: TicketRow[] = [];

  for (const item of items) {
    const ticketCount = item.seatId !== null ? 1 : item.quantity;

    for (let i = 0; i < ticketCount; i++) {
      const ticketId = crypto.randomUUID();
      const { qrSignature } = signQrPayload(
        { ticketId, eventId: order.eventId },
        qrSigningSecret,
      );

      let inserted: TicketRow | undefined;
      for (let attempt = 0; attempt < MAX_TICKET_CODE_ATTEMPTS; attempt++) {
        // Use ON CONFLICT DO NOTHING so a rare code collision does not abort the payment transaction.
        const [row] = await tx
          .insert(tickets)
          .values({
            id: ticketId,
            orderId: order.id,
            eventId: order.eventId,
            tierId: item.tierId,
            seatId: item.seatId,
            ownerName: order.contactName,
            ownerEmail: order.contactEmail,
            ticketCode: generateTicketCode(),
            qrSignature,
            status: 'VALID',
          })
          .onConflictDoNothing({ target: tickets.ticketCode })
          .returning();

        if (row) {
          inserted = row;
          break;
        }
      }

      if (!inserted) {
        throw new Error('Failed to generate a unique ticket code');
      }
      issued.push(inserted);
    }
  }

  return issued;
}

export async function listUserTickets(db: Database, userId: string): Promise<UserTicketItem[]> {
  const rows = await db
    .select({
      id: tickets.id,
      orderId: tickets.orderId,
      orderCode: orders.orderCode,
      eventId: tickets.eventId,
      eventTitle: events.title,
      eventSlug: events.slug,
      venueName: events.venueName,
      city: events.city,
      startAt: events.startAt,
      bannerUrl: events.bannerUrl,
      tierName: ticketTiers.name,
      tierType: ticketTiers.type,
      section: seats.section,
      rowLabel: seats.rowLabel,
      seatNumber: seats.seatNumber,
      ticketCode: tickets.ticketCode,
      qrSignature: tickets.qrSignature,
      ownerName: tickets.ownerName,
      ownerEmail: tickets.ownerEmail,
      status: tickets.status,
      checkedInAt: tickets.checkedInAt,
      cancelledAt: tickets.cancelledAt,
    })
    .from(tickets)
    .innerJoin(orders, eq(tickets.orderId, orders.id))
    .innerJoin(events, eq(tickets.eventId, events.id))
    .innerJoin(ticketTiers, eq(tickets.tierId, ticketTiers.id))
    .leftJoin(seats, eq(tickets.seatId, seats.id))
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.paidAt), desc(orders.createdAt), asc(tickets.ticketCode));

  return rows.map((row) => ({
    id: row.id,
    orderId: row.orderId,
    orderCode: row.orderCode,
    eventId: row.eventId,
    event: {
      title: row.eventTitle,
      slug: row.eventSlug,
      venueName: row.venueName,
      city: row.city,
      startAt: row.startAt.toISOString(),
      bannerUrl: row.bannerUrl,
    },
    tier: {
      name: row.tierName,
      type: row.tierType,
    },
    seat:
      row.section !== null && row.rowLabel !== null && row.seatNumber !== null
        ? {
            section: row.section,
            rowLabel: row.rowLabel,
            seatNumber: row.seatNumber,
          }
        : null,
    seatLabel: formatSeatLabel(row.rowLabel, row.seatNumber),
    ticketCode: row.ticketCode,
    qrPayload: reconstructQrPayload(row.id, row.eventId, row.qrSignature),
    ownerName: row.ownerName,
    ownerEmail: row.ownerEmail,
    status: row.status,
    checkedInAt: row.checkedInAt ? row.checkedInAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
  }));
}

export async function revokeTicket(db: Database, ticketId: string): Promise<SerializedTicket> {
  // Revoke leaves seats.status as SOLD to preserve the audit trail and prevent reselling.
  const [updated] = await db
    .update(tickets)
    .set({
      status: 'CANCELLED',
      cancelledAt: sql`NOW()`,
    })
    .where(and(eq(tickets.id, ticketId), eq(tickets.status, 'VALID')))
    .returning();

  if (updated) {
    return serializeTicket(updated);
  }

  const [existing] = await db
    .select({ status: tickets.status })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
    .limit(1);

  if (!existing) {
    throw new TicketError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
  }

  throw new TicketError(
    409,
    'TICKET_NOT_REVOCABLE',
    `Cannot revoke ticket with status ${existing.status}`,
  );
}

interface JoinedTicketLookup {
  id: string;
  eventId: string;
  ticketCode: string;
  ownerName: string;
  ownerEmail: string;
  status: TicketStatus;
  checkedInAt: Date | null;
  cancelledAt: Date | null;
  tierName: string;
  rowLabel: string | null;
  seatNumber: number | null;
}

async function fetchTicketLookup(
  db: Database,
  matcher: { id: string } | { ticketCode: string },
): Promise<JoinedTicketLookup | null> {
  const condition =
    'id' in matcher ? eq(tickets.id, matcher.id) : eq(tickets.ticketCode, matcher.ticketCode);

  const [row] = await db
    .select({
      id: tickets.id,
      eventId: tickets.eventId,
      ticketCode: tickets.ticketCode,
      ownerName: tickets.ownerName,
      ownerEmail: tickets.ownerEmail,
      status: tickets.status,
      checkedInAt: tickets.checkedInAt,
      cancelledAt: tickets.cancelledAt,
      tierName: ticketTiers.name,
      rowLabel: seats.rowLabel,
      seatNumber: seats.seatNumber,
    })
    .from(tickets)
    .innerJoin(ticketTiers, eq(tickets.tierId, ticketTiers.id))
    .leftJoin(seats, eq(tickets.seatId, seats.id))
    .where(condition)
    .limit(1);

  return row ?? null;
}

function toCheckInSummary(row: JoinedTicketLookup, includeCancelledAt: boolean): CheckInTicketSummary {
  const summary: CheckInTicketSummary = {
    id: row.id,
    ticketCode: row.ticketCode,
    ownerName: row.ownerName,
    ownerEmail: row.ownerEmail,
    tierName: row.tierName,
    seatLabel: formatSeatLabel(row.rowLabel, row.seatNumber),
    checkedInAt: row.checkedInAt ? row.checkedInAt.toISOString() : null,
  };
  if (includeCancelledAt) {
    summary.cancelledAt = row.cancelledAt ? row.cancelledAt.toISOString() : null;
  }
  return summary;
}

export async function verifyAndCheckInTicket(
  db: Database,
  redis: Redis,
  input: CheckInVerifyInput,
  staffId: string,
  ip: string,
  qrSigningSecret: string,
): Promise<CheckInVerifyResult> {
  await enforceCheckInRateLimit(redis, ip, staffId);

  let matcher: { id: string } | { ticketCode: string };
  if (input.qrPayload) {
    const verified = verifyQrPayload(input.qrPayload, qrSigningSecret);
    if (!verified.valid || !verified.ticketId || !verified.eventId) {
      return {
        statusCode: 400,
        body: {
          status: 'INVALID',
          message: 'Signature QR tidak valid',
        },
      };
    }
    if (verified.eventId !== input.eventId) {
      return {
        statusCode: 400,
        body: {
          status: 'INVALID',
          message: 'Tiket milik event lain',
        },
      };
    }
    matcher = { id: verified.ticketId };
  } else {
    matcher = { ticketCode: normalizeTicketCode(input.ticketCode!) };
  }

  const targetCondition =
    'id' in matcher
      ? and(eq(tickets.id, matcher.id), eq(tickets.eventId, input.eventId), eq(tickets.status, 'VALID'))
      : and(
          eq(tickets.ticketCode, matcher.ticketCode),
          eq(tickets.eventId, input.eventId),
          eq(tickets.status, 'VALID'),
        );

  const [updated] = await db
    .update(tickets)
    .set({
      status: 'CHECKED_IN',
      checkedInAt: sql`NOW()`,
      checkedInBy: staffId,
    })
    .where(targetCondition)
    .returning({ id: tickets.id });

  if (updated) {
    const row = await fetchTicketLookup(db, { id: updated.id });
    if (!row) {
      return {
        statusCode: 400,
        body: {
          status: 'INVALID',
          message: 'Tiket tidak ditemukan',
        },
      };
    }
    return {
      statusCode: 200,
      body: {
        status: 'SUCCESS',
        ticket: toCheckInSummary(row, false),
      },
    };
  }

  const existing = await fetchTicketLookup(db, matcher);
  if (!existing) {
    return {
      statusCode: 400,
      body: {
        status: 'INVALID',
        message: 'Tiket tidak ditemukan',
      },
    };
  }
  if (existing.eventId !== input.eventId) {
    return {
      statusCode: 400,
      body: {
        status: 'INVALID',
        message: 'Tiket milik event lain',
      },
    };
  }
  if (existing.status === 'CHECKED_IN') {
    const checkedInAt = existing.checkedInAt ? existing.checkedInAt.toISOString() : null;
    return {
      statusCode: 409,
      body: {
        status: 'ALREADY_USED',
        checkedInAt,
        ticket: toCheckInSummary(existing, true),
      },
    };
  }
  if (existing.status === 'CANCELLED') {
    return {
      statusCode: 400,
      body: {
        status: 'CANCELLED',
        ticket: toCheckInSummary(existing, true),
      },
    };
  }

  return {
    statusCode: 400,
    body: {
      status: 'INVALID',
      message: 'Tiket tidak dapat diverifikasi',
    },
  };
}
