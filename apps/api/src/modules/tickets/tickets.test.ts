import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { config, type AppConfig } from '../../config.js';
import { createDb, createPool, type Database } from '../../db/index.js';
import { runMigrations } from '../../db/migrate.js';
import {
  events,
  orderItems,
  orders,
  paymentWebhookLogs,
  seats,
  tickets,
  ticketTiers,
  users,
} from '../../db/schema.js';
import { AUTH_COOKIE_NAME, signAuthToken } from '../../plugins/auth.js';
import { createRedisClient } from '../../redis/index.js';
import { buildApp } from '../../app.js';
import { signQrPayload, verifyQrPayload } from './qr.js';

const TEST_QR_SECRET = 'test-qr-signing-secret-0123456789abcdef';
const TEST_SIMULATOR_SECRET = 'test-simulator-webhook-secret-tickets';
const TICKET_CODE_REGEX = /^TIX-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...config,
    nodeEnv: 'test',
    enableDemoAuth: true,
    paymentProvider: 'simulator',
    qrSigningSecret: TEST_QR_SECRET,
    simulatorWebhookSecret: TEST_SIMULATOR_SECRET,
    webOrigin: 'http://localhost:3000',
    ...overrides,
  };
}

function uniqueSuffix(): string {
  return crypto.randomUUID().slice(0, 8);
}

interface MyTicketItem {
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
    type: 'SEATED' | 'QUOTA';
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
  status: 'VALID' | 'CHECKED_IN' | 'CANCELLED';
  checkedInAt: string | null;
  cancelledAt: string | null;
}

describe('QR Signing Helpers', () => {
  it('signs and verifies valid ticket payloads', () => {
    const ticketId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const signed = signQrPayload({ ticketId, eventId }, TEST_QR_SECRET);

    expect(signed.qrPayload).toBe(`${ticketId}.${eventId}.${signed.qrSignature}`);
    expect(verifyQrPayload(signed.qrPayload, TEST_QR_SECRET)).toEqual({
      valid: true,
      ticketId,
      eventId,
    });
  });

  it('rejects wrong secret, tampered signature, altered UUID, and malformed tokens', () => {
    const ticketId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const { qrPayload, qrSignature } = signQrPayload({ ticketId, eventId }, TEST_QR_SECRET);

    const flippedChar = qrSignature[0] === 'a' ? 'b' : 'a';
    const tamperedSig = `${flippedChar}${qrSignature.slice(1)}`;

    expect(verifyQrPayload(qrPayload, 'different-secret-value-0123456789')).toEqual({
      valid: false,
    });
    expect(verifyQrPayload(`${ticketId}.${eventId}.${tamperedSig}`, TEST_QR_SECRET)).toEqual({
      valid: false,
    });
    expect(
      verifyQrPayload(`${ticketId.toUpperCase()}.${eventId}.${qrSignature}`, TEST_QR_SECRET),
    ).toEqual({ valid: false });
    expect(verifyQrPayload(`${ticketId}.${eventId}`, TEST_QR_SECRET)).toEqual({ valid: false });
    expect(verifyQrPayload(`${qrPayload}.extra`, TEST_QR_SECRET)).toEqual({ valid: false });
    expect(verifyQrPayload(`not-a-uuid.${eventId}.${qrSignature}`, TEST_QR_SECRET)).toEqual({
      valid: false,
    });
    expect(verifyQrPayload('', TEST_QR_SECRET)).toEqual({ valid: false });
  });
});

describe('Signed E-Ticket Issuance, Manual Revoke & Anti-Replay QR Gate Check-In', () => {
  const pool = createPool(config.databaseUrl);
  const db: Database = createDb(pool);
  const redis = createRedisClient(config.redisUrl);
  const testConfig = makeTestConfig();

  const createdEventIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdRedisKeys: string[] = [];

  let app: Awaited<ReturnType<typeof buildApp>>;
  let organizerId = '';
  let organizerCookie = '';
  let sharedPasswordHash = '';

  async function createSession(label: string, role: 'BUYER' | 'ORGANIZER' = 'BUYER') {
    const suffix = crypto.randomUUID();
    const email = `tix-test-${label}-${suffix}@test.tixflow.local`;
    const name = `${role === 'ORGANIZER' ? 'Org' : 'Buyer'} ${label}`;
    const [created] = await db
      .insert(users)
      .values({
        name,
        email,
        passwordHash: sharedPasswordHash,
        role,
        isEphemeral: true,
      })
      .returning();
    const user = created!;
    createdUserIds.push(user.id);

    const token = await signAuthToken(
      {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        isEphemeral: user.isEphemeral,
      },
      testConfig,
    );

    return {
      userId: user.id,
      email: user.email,
      name: user.name,
      cookie: `${AUTH_COOKIE_NAME}=${token}`,
    };
  }

  async function createHybridEvent() {
    const tag = uniqueSuffix();
    const [event] = await db
      .insert(events)
      .values({
        organizerId,
        slug: `tix-hybrid-${tag}`,
        title: `Tix Hybrid ${tag}`,
        description: 'Hybrid test event for ticket issuance and check-in.',
        category: 'CONCERT',
        venueName: 'Balai Sarbini',
        city: 'Jakarta',
        bannerUrl: '/banners/concert-hall.svg',
        startAt: new Date('2027-11-15T12:00:00Z'),
        endAt: new Date('2027-11-15T15:00:00Z'),
        venuePreset: 'INTIMATE_THEATER',
        status: 'PUBLISHED',
      })
      .returning();
    createdEventIds.push(event!.id);

    const [vipTier] = await db
      .insert(ticketTiers)
      .values({
        eventId: event!.id,
        name: 'VIP Seated',
        zoneKey: 'vip_seated',
        type: 'SEATED',
        priceIdr: 500_000,
        totalQuota: 4,
        availableQuota: 4,
        isActive: true,
        sortOrder: 1,
      })
      .returning();

    const [festivalTier] = await db
      .insert(ticketTiers)
      .values({
        eventId: event!.id,
        name: 'Festival Standing',
        zoneKey: 'festival',
        type: 'QUOTA',
        priceIdr: 200_000,
        totalQuota: 20,
        availableQuota: 20,
        isActive: true,
        sortOrder: 2,
      })
      .returning();

    const insertedSeats = await db
      .insert(seats)
      .values([
        { eventId: event!.id, tierId: vipTier!.id, section: 'VIP', rowLabel: 'A', seatNumber: 1 },
        { eventId: event!.id, tierId: vipTier!.id, section: 'VIP', rowLabel: 'A', seatNumber: 2 },
        { eventId: event!.id, tierId: vipTier!.id, section: 'VIP', rowLabel: 'A', seatNumber: 3 },
        { eventId: event!.id, tierId: vipTier!.id, section: 'VIP', rowLabel: 'A', seatNumber: 4 },
      ])
      .returning();

    return {
      event: event!,
      vipTier: vipTier!,
      festivalTier: festivalTier!,
      seats: insertedSeats.sort((a, b) => a.seatNumber - b.seatNumber),
    };
  }

  async function purchaseTickets(params: {
    cookie: string;
    eventId: string;
    seatIds?: string[];
    quotaItems?: Array<{ tierId: string; quantity: number }>;
    contactName: string;
    contactEmail: string;
  }) {
    const reserveRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: params.cookie },
      payload: {
        eventId: params.eventId,
        seatIds: params.seatIds ?? [],
        quotaItems: params.quotaItems ?? [],
      },
    });
    expect(reserveRes.statusCode).toBe(201);
    const order = reserveRes.json<{ orderId: string; orderCode: string }>();

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderId}/pay`,
      headers: { cookie: params.cookie },
      payload: {
        contactName: params.contactName,
        contactEmail: params.contactEmail,
      },
    });
    expect(payRes.statusCode).toBe(200);
    const payment = payRes.json<{ paymentRef: string }>();

    const triggerRes = await app.inject({
      method: 'POST',
      url: '/api/simulator/trigger',
      headers: { cookie: params.cookie },
      payload: {
        paymentRef: payment.paymentRef,
        action: 'success',
      },
    });
    expect(triggerRes.statusCode).toBe(200);
    expect(triggerRes.json<{ orderStatus: string }>().orderStatus).toBe('PAID');

    return { orderId: order.orderId, orderCode: order.orderCode, paymentRef: payment.paymentRef };
  }

  async function fetchMyTickets(cookie: string): Promise<MyTicketItem[]> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/tickets/me',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ tickets: MyTicketItem[] }>();
    return body.tickets;
  }

  beforeAll(async () => {
    await runMigrations(pool);
    sharedPasswordHash = await bcrypt.hash('TestPass123!', 4);

    const orgSession = await createSession('main-org', 'ORGANIZER');
    organizerId = orgSession.userId;
    organizerCookie = orgSession.cookie;

    app = await buildApp({
      db,
      redis,
      config: testConfig,
      onSeatUpdate: async () => {},
    });
    await app.ready();
  });

  beforeEach(async () => {
    const rateKeys = await redis.keys('rl:checkin:verify:*');
    if (rateKeys.length > 0) {
      await redis.del(...rateKeys);
    }
  });

  afterAll(async () => {
    await app.close();

    if (createdRedisKeys.length > 0) {
      await redis.del(...createdRedisKeys);
    }

    if (createdEventIds.length > 0) {
      const testOrders = await db
        .select({ id: orders.id })
        .from(orders)
        .where(inArray(orders.eventId, createdEventIds));
      const orderIds = testOrders.map((o) => o.id);
      await db.delete(tickets).where(inArray(tickets.eventId, createdEventIds));
      if (orderIds.length > 0) {
        await db
          .delete(paymentWebhookLogs)
          .where(inArray(paymentWebhookLogs.orderId, orderIds));
        await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
      }
      await db.delete(seats).where(inArray(seats.eventId, createdEventIds));
      await db.delete(orders).where(inArray(orders.eventId, createdEventIds));
      await db.delete(ticketTiers).where(inArray(ticketTiers.eventId, createdEventIds));
      await db.delete(events).where(inArray(events.id, createdEventIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }

    await redis.quit();
    await pool.end();
  });

  it('mints 2 seated + 2 quota signed tickets on paid order and ignores duplicate webhook', async () => {
    const buyer = await createSession('mint');
    const fixture = await createHybridEvent();
    const targetSeatIds = [fixture.seats[0]!.id, fixture.seats[1]!.id];

    const purchase = await purchaseTickets({
      cookie: buyer.cookie,
      eventId: fixture.event.id,
      seatIds: targetSeatIds,
      quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 2 }],
      contactName: 'Siti Aminah',
      contactEmail: 'siti@example.com',
    });

    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/simulator/trigger',
      headers: { cookie: buyer.cookie },
      payload: { paymentRef: purchase.paymentRef, action: 'duplicate' },
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json<{ idempotent: boolean }>().idempotent).toBe(true);

    const myTickets = await fetchMyTickets(buyer.cookie);
    expect(myTickets).toHaveLength(4);

    const codes = new Set(myTickets.map((t) => t.ticketCode));
    expect(codes.size).toBe(4);

    const seatedTickets = myTickets.filter((t) => t.tier.type === 'SEATED');
    const quotaTickets = myTickets.filter((t) => t.tier.type === 'QUOTA');
    expect(seatedTickets).toHaveLength(2);
    expect(quotaTickets).toHaveLength(2);

    expect(seatedTickets.map((t) => t.seatLabel).sort()).toEqual(['A-01', 'A-02']);
    for (const t of quotaTickets) {
      expect(t.seat).toBeNull();
      expect(t.seatLabel).toBeNull();
    }

    for (const t of myTickets) {
      expect(t.orderId).toBe(purchase.orderId);
      expect(t.orderCode).toBe(purchase.orderCode);
      expect(t.ticketCode).toMatch(TICKET_CODE_REGEX);
      expect(t.ownerName).toBe('Siti Aminah');
      expect(t.ownerEmail).toBe('siti@example.com');
      expect(t.status).toBe('VALID');
      expect(t.checkedInAt).toBeNull();
      expect(t.cancelledAt).toBeNull();
      expect(t.event).toMatchObject({
        title: fixture.event.title,
        slug: fixture.event.slug,
        venueName: fixture.event.venueName,
        city: fixture.event.city,
        bannerUrl: fixture.event.bannerUrl,
      });
      expect(verifyQrPayload(t.qrPayload, TEST_QR_SECRET)).toEqual({
        valid: true,
        ticketId: t.id,
        eventId: fixture.event.id,
      });
    }
  });

  it('rejects tampered QR and wrong eventId, and allows manual ticketCode fallback', async () => {
    const buyer = await createSession('verify-fallback');
    const eventA = await createHybridEvent();
    const eventB = await createHybridEvent();

    await purchaseTickets({
      cookie: buyer.cookie,
      eventId: eventA.event.id,
      seatIds: [eventA.seats[0]!.id],
      contactName: 'Budi Santoso',
      contactEmail: 'budi@example.com',
    });

    const [ticket] = await fetchMyTickets(buyer.cookie);
    expect(ticket).toBeDefined();

    const parts = ticket!.qrPayload.split('.');
    const sig = parts[2]!;
    const tamperedSig = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
    const tamperedPayload = `${parts[0]}.${parts[1]}.${tamperedSig}`;

    const tamperedRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: { eventId: eventA.event.id, qrPayload: tamperedPayload },
    });
    expect(tamperedRes.statusCode).toBe(400);
    expect(tamperedRes.json<{ status: string }>().status).toBe('INVALID');

    const wrongEventQrRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: { eventId: eventB.event.id, qrPayload: ticket!.qrPayload },
    });
    expect(wrongEventQrRes.statusCode).toBe(400);
    expect(wrongEventQrRes.json<{ status: string; message: string }>()).toMatchObject({
      status: 'INVALID',
      message: 'Tiket milik event lain',
    });

    const wrongEventCodeRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: { eventId: eventB.event.id, ticketCode: ticket!.ticketCode },
    });
    expect(wrongEventCodeRes.statusCode).toBe(400);
    expect(wrongEventCodeRes.json<{ status: string; message: string }>()).toMatchObject({
      status: 'INVALID',
      message: 'Tiket milik event lain',
    });

    const unknownCodeRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: { eventId: eventA.event.id, ticketCode: 'TIX-ZZZZ-9999' },
    });
    expect(unknownCodeRes.statusCode).toBe(400);
    expect(unknownCodeRes.json<{ status: string }>().status).toBe('INVALID');

    const manualRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: {
        eventId: eventA.event.id,
        ticketCode: `  ${ticket!.ticketCode.toLowerCase()}  `,
      },
    });
    expect(manualRes.statusCode).toBe(200);
    const manualBody = manualRes.json<{
      status: string;
      ticket: {
        id: string;
        ticketCode: string;
        ownerName: string;
        ownerEmail: string;
        tierName: string;
        seatLabel: string | null;
        checkedInAt: string;
      };
    }>();
    expect(manualBody.status).toBe('SUCCESS');
    expect(manualBody.ticket).toMatchObject({
      id: ticket!.id,
      ticketCode: ticket!.ticketCode,
      ownerName: 'Budi Santoso',
      ownerEmail: 'budi@example.com',
      tierName: 'VIP Seated',
      seatLabel: 'A-01',
    });
    expect(manualBody.ticket.checkedInAt).toBeTruthy();
  });

  it('allows exactly 1 SUCCESS and 1 ALREADY_USED on concurrent double QR scan', async () => {
    const buyer = await createSession('double-scan');
    const fixture = await createHybridEvent();

    await purchaseTickets({
      cookie: buyer.cookie,
      eventId: fixture.event.id,
      quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 1 }],
      contactName: 'Dewi Lestari',
      contactEmail: 'dewi@example.com',
    });

    const [ticket] = await fetchMyTickets(buyer.cookie);
    expect(ticket).toBeDefined();

    const [res1, res2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/checkin/verify',
        headers: { cookie: organizerCookie },
        payload: { eventId: fixture.event.id, qrPayload: ticket!.qrPayload },
      }),
      app.inject({
        method: 'POST',
        url: '/api/checkin/verify',
        headers: { cookie: organizerCookie },
        payload: { eventId: fixture.event.id, qrPayload: ticket!.qrPayload },
      }),
    ]);

    const responses = [res1, res2].sort((a, b) => a.statusCode - b.statusCode);
    const winner = responses[0]!;
    const loser = responses[1]!;

    expect(winner.statusCode).toBe(200);
    expect(loser.statusCode).toBe(409);

    const winnerBody = winner.json<{
      status: string;
      ticket: { id: string; checkedInAt: string };
    }>();
    const loserBody = loser.json<{
      status: string;
      checkedInAt: string | null;
      ticket: { id: string };
    }>();

    expect(winnerBody.status).toBe('SUCCESS');
    expect(winnerBody.ticket.id).toBe(ticket!.id);
    expect(winnerBody.ticket.checkedInAt).toBeTruthy();

    expect(loserBody.status).toBe('ALREADY_USED');
    expect(loserBody.checkedInAt).toBe(winnerBody.ticket.checkedInAt);
    expect(loserBody.ticket.id).toBe(ticket!.id);
  });

  it('revokes VALID ticket without reopening seat, rejects scan as CANCELLED, and blocks revoking CHECKED_IN', async () => {
    const buyer = await createSession('revoke');
    const fixture = await createHybridEvent();
    const seatOne = fixture.seats[0]!;
    const seatTwo = fixture.seats[1]!;

    await purchaseTickets({
      cookie: buyer.cookie,
      eventId: fixture.event.id,
      seatIds: [seatOne.id, seatTwo.id],
      contactName: 'Andi Wijaya',
      contactEmail: 'andi@example.com',
    });

    const myTickets = await fetchMyTickets(buyer.cookie);
    const ticketOne = myTickets.find((t) => t.seatLabel === 'A-01')!;
    const ticketTwo = myTickets.find((t) => t.seatLabel === 'A-02')!;

    const missingRes = await app.inject({
      method: 'POST',
      url: `/api/organizer/tickets/${crypto.randomUUID()}/revoke`,
      headers: { cookie: organizerCookie },
    });
    expect(missingRes.statusCode).toBe(404);

    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/organizer/tickets/${ticketOne.id}/revoke`,
      headers: { cookie: organizerCookie },
    });
    expect(revokeRes.statusCode).toBe(200);
    const revokedBody = revokeRes.json<{
      ticket: { id: string; status: string; cancelledAt: string | null };
    }>();
    expect(revokedBody.ticket.id).toBe(ticketOne.id);
    expect(revokedBody.ticket.status).toBe('CANCELLED');
    expect(revokedBody.ticket.cancelledAt).toBeTruthy();

    const revokeAgainRes = await app.inject({
      method: 'POST',
      url: `/api/organizer/tickets/${ticketOne.id}/revoke`,
      headers: { cookie: organizerCookie },
    });
    expect(revokeAgainRes.statusCode).toBe(409);

    const [seatAfterRevoke] = await db
      .select({ status: seats.status })
      .from(seats)
      .where(eq(seats.id, seatOne.id))
      .limit(1);
    expect(seatAfterRevoke?.status).toBe('SOLD');

    const scanRevokedQrRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: { eventId: fixture.event.id, qrPayload: ticketOne.qrPayload },
    });
    expect(scanRevokedQrRes.statusCode).toBe(400);
    expect(scanRevokedQrRes.json<{ status: string }>().status).toBe('CANCELLED');

    const scanRevokedCodeRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: { eventId: fixture.event.id, ticketCode: ticketOne.ticketCode },
    });
    expect(scanRevokedCodeRes.statusCode).toBe(400);
    expect(scanRevokedCodeRes.json<{ status: string }>().status).toBe('CANCELLED');

    const checkInTwoRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: organizerCookie },
      payload: { eventId: fixture.event.id, qrPayload: ticketTwo.qrPayload },
    });
    expect(checkInTwoRes.statusCode).toBe(200);

    const revokeCheckedInRes = await app.inject({
      method: 'POST',
      url: `/api/organizer/tickets/${ticketTwo.id}/revoke`,
      headers: { cookie: organizerCookie },
    });
    expect(revokeCheckedInRes.statusCode).toBe(409);
  });

  it('enforces buyer ownership, organizer RBAC, and Redis rate limiting on check-in', async () => {
    const buyerA = await createSession('owner-a');
    const buyerB = await createSession('owner-b');
    const fixture = await createHybridEvent();

    await purchaseTickets({
      cookie: buyerA.cookie,
      eventId: fixture.event.id,
      quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 1 }],
      contactName: 'Owner A',
      contactEmail: 'owner-a@example.com',
    });

    const ticketsA = await fetchMyTickets(buyerA.cookie);
    const ticketsB = await fetchMyTickets(buyerB.cookie);
    expect(ticketsA).toHaveLength(1);
    expect(ticketsB).toHaveLength(0);

    const unauthMe = await app.inject({ method: 'GET', url: '/api/tickets/me' });
    expect(unauthMe.statusCode).toBe(401);

    const unauthRevoke = await app.inject({
      method: 'POST',
      url: `/api/organizer/tickets/${ticketsA[0]!.id}/revoke`,
    });
    expect(unauthRevoke.statusCode).toBe(401);

    const unauthCheckIn = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      payload: { eventId: fixture.event.id, qrPayload: ticketsA[0]!.qrPayload },
    });
    expect(unauthCheckIn.statusCode).toBe(401);

    const buyerRevoke = await app.inject({
      method: 'POST',
      url: `/api/organizer/tickets/${ticketsA[0]!.id}/revoke`,
      headers: { cookie: buyerB.cookie },
    });
    expect(buyerRevoke.statusCode).toBe(403);

    const buyerCheckIn = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: buyerA.cookie },
      payload: { eventId: fixture.event.id, qrPayload: ticketsA[0]!.qrPayload },
    });
    expect(buyerCheckIn.statusCode).toBe(403);

    // Pre-fill the rate-limit bucket so the next request deterministically hits 429.
    const rateLimitOrg = await createSession('rl-org', 'ORGANIZER');
    const rateKey = `rl:checkin:verify:127.0.0.1:${rateLimitOrg.userId}`;
    createdRedisKeys.push(rateKey);
    await redis.set(rateKey, '60', 'EX', 60);

    const rateLimitedRes = await app.inject({
      method: 'POST',
      url: '/api/checkin/verify',
      headers: { cookie: rateLimitOrg.cookie },
      payload: { eventId: fixture.event.id, qrPayload: ticketsA[0]!.qrPayload },
    });
    expect(rateLimitedRes.statusCode).toBe(429);
    expect(rateLimitedRes.headers['retry-after']).toBeDefined();
  });
});
