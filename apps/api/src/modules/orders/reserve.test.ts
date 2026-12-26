import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { config, type AppConfig } from '../../config.js';
import { createDb, createPool, type Database } from '../../db/index.js';
import { runMigrations } from '../../db/migrate.js';
import {
  events,
  orderItems,
  orders,
  seats,
  ticketTiers,
  tickets,
  users,
} from '../../db/schema.js';
import { AUTH_COOKIE_NAME, signAuthToken } from '../../plugins/auth.js';
import { createRedisClient } from '../../redis/index.js';
import { buildApp } from '../../app.js';
import type { SeatUpdatePayload } from './types.js';
import { startExpiryWorker, sweepExpiredOrders } from './expiry-worker.js';

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...config,
    nodeEnv: 'test',
    enableDemoAuth: true,
    ...overrides,
  };
}

function uniqueSuffix(): string {
  return crypto.randomUUID().slice(0, 8);
}

describe('Atomic reservation engine & auto-release expiry worker', () => {
  const pool = createPool(config.databaseUrl);
  const db: Database = createDb(pool);
  const redis = createRedisClient(config.redisUrl);
  const testConfig = makeTestConfig();

  const createdEventIds: string[] = [];
  const createdUserIds: string[] = [];
  const seatUpdates: SeatUpdatePayload[] = [];

  let app: Awaited<ReturnType<typeof buildApp>>;
  let organizerId = '';
  let sharedPasswordHash = '';

  async function createBuyerSession(label: string): Promise<{ userId: string; cookie: string }> {
    const suffix = crypto.randomUUID();
    const email = `order-test-${label}-${suffix}@test.tixflow.local`;
    const name = `Buyer ${label}`;
    const [created] = await db
      .insert(users)
      .values({
        name,
        email,
        passwordHash: sharedPasswordHash,
        role: 'BUYER',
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
    return { userId: user.id, cookie: `${AUTH_COOKIE_NAME}=${token}` };
  }

  async function createHybridEvent(opts: {
    status?: 'DRAFT' | 'PUBLISHED' | 'SOLD_OUT' | 'ENDED';
    vipPrice?: number;
    festivalPrice?: number;
    festivalQuota?: number;
  } = {}) {
    const tag = uniqueSuffix();
    const [event] = await db
      .insert(events)
      .values({
        organizerId,
        slug: `reserve-hybrid-${tag}`,
        title: `Reserve Hybrid ${tag}`,
        description: 'Hybrid test event for atomic reservation tests.',
        category: 'CONCERT',
        venueName: 'Test Hall',
        city: 'Jakarta',
        bannerUrl: '/banners/concert-hall.svg',
        startAt: new Date('2027-09-01T12:00:00Z'),
        endAt: new Date('2027-09-01T15:00:00Z'),
        venuePreset: 'INTIMATE_THEATER',
        status: opts.status ?? 'PUBLISHED',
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
        priceIdr: opts.vipPrice ?? 500_000,
        totalQuota: 8,
        availableQuota: 8,
        isActive: true,
        sortOrder: 1,
      })
      .returning();

    const [festivalTier] = await db
      .insert(ticketTiers)
      .values({
        eventId: event!.id,
        name: 'Festival Standing',
        zoneKey: 'standing',
        type: 'QUOTA',
        priceIdr: opts.festivalPrice ?? 200_000,
        totalQuota: opts.festivalQuota ?? 10,
        availableQuota: opts.festivalQuota ?? 10,
        isActive: true,
        sortOrder: 2,
      })
      .returning();

    const seatValues = Array.from({ length: 8 }, (_, idx) => ({
      eventId: event!.id,
      tierId: vipTier!.id,
      section: 'VIP',
      rowLabel: 'A',
      seatNumber: idx + 1,
      status: 'AVAILABLE' as const,
    }));
    const insertedSeats = await db.insert(seats).values(seatValues).returning();

    return {
      event: event!,
      vipTier: vipTier!,
      festivalTier: festivalTier!,
      seats: insertedSeats,
    };
  }

  beforeAll(async () => {
    await runMigrations(pool);
    sharedPasswordHash = await bcrypt.hash('test-password-123', 4);

    const [org] = await db
      .insert(users)
      .values({
        name: 'Order Test Organizer',
        email: `order-test-org-${uniqueSuffix()}@test.tixflow.local`,
        passwordHash: sharedPasswordHash,
        role: 'ORGANIZER',
        isEphemeral: true,
      })
      .returning();
    organizerId = org!.id;
    createdUserIds.push(organizerId);

    app = await buildApp({
      db,
      redis,
      config: testConfig,
      onSeatUpdate: (payload) => {
        seatUpdates.push(payload);
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      const rlKeys = createdUserIds.map((id) => `rl:orders:reserve:${id}`);
      await redis.del(...rlKeys);
    }
    if (createdEventIds.length > 0) {
      await db.delete(tickets).where(inArray(tickets.eventId, createdEventIds));
      await db.delete(orders).where(inArray(orders.eventId, createdEventIds));
      await db.delete(events).where(inArray(events.id, createdEventIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await redis.quit();
    await pool.end();
  });

  it('reserves a hybrid order (2 VIP seats + 2 Festival quota) with exact 5% fee and rejects 5 tickets', async () => {
    const fixture = await createHybridEvent({
      vipPrice: 500_000,
      festivalPrice: 200_000,
      festivalQuota: 10,
    });
    const buyer = await createBuyerSession('hybrid');
    const selectedSeats = [fixture.seats[0]!.id, fixture.seats[1]!.id];

    const tooManyRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyer.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: selectedSeats,
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 3 }],
      },
    });
    expect(tooManyRes.statusCode).toBe(400);

    seatUpdates.length = 0;
    const reserveRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyer.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: selectedSeats,
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 2 }],
      },
    });
    expect(reserveRes.statusCode).toBe(201);

    const body = reserveRes.json<{
      orderId: string;
      orderCode: string;
      expiresAt: string;
      serverTime: string;
      subtotalIdr: number;
      serviceFeeIdr: number;
      totalIdr: number;
    }>();
    expect(body.orderId).toBeTruthy();
    expect(body.orderCode).toMatch(/^TF-/);
    expect(body.subtotalIdr).toBe(1_400_000);
    expect(body.serviceFeeIdr).toBe(70_000);
    expect(body.totalIdr).toBe(1_470_000);

    const holdMs = Date.parse(body.expiresAt) - Date.parse(body.serverTime);
    expect(holdMs).toBeGreaterThanOrEqual(599_000);
    expect(holdMs).toBeLessThanOrEqual(601_000);

    const [vipRow] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.vipTier.id));
    const [festRow] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(vipRow?.availableQuota).toBe(6);
    expect(festRow?.availableQuota).toBe(8);

    const reservedSeats = await db
      .select()
      .from(seats)
      .where(inArray(seats.id, selectedSeats));
    for (const seat of reservedSeats) {
      expect(seat.status).toBe('HELD');
      expect(seat.heldByOrderId).toBe(body.orderId);
      expect(seat.heldUntil).not.toBeNull();
    }

    expect(seatUpdates).toHaveLength(1);
    expect(seatUpdates[0]?.eventId).toBe(fixture.event.id);
    expect(seatUpdates[0]?.seats).toHaveLength(2);
    expect(seatUpdates[0]?.seats.every((s) => s.status === 'HELD')).toBe(true);
    expect(seatUpdates[0]?.tiers).toEqual(
      expect.arrayContaining([
        { id: fixture.vipTier.id, availableQuota: 6 },
        { id: fixture.festivalTier.id, availableQuota: 8 },
      ]),
    );

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/orders/${body.orderId}`,
      headers: { cookie: buyer.cookie },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json<{
      status: string;
      subtotalIdr: number;
      serviceFeeIdr: number;
      totalIdr: number;
      expiresAt: string;
      serverTime: string;
      contactName: string;
      contactEmail: string;
      items: Array<{ seatId: string | null; seatLabel: string | null; tierName: string; quantity: number }>;
    }>();
    expect(detail.status).toBe('PENDING');
    expect(detail.subtotalIdr).toBe(1_400_000);
    expect(detail.serviceFeeIdr).toBe(70_000);
    expect(detail.totalIdr).toBe(1_470_000);
    expect(detail.contactName).toBe('Buyer hybrid');
    expect(detail.contactEmail).toContain('@test.tixflow.local');
    expect(detail.items).toHaveLength(3);
    expect(detail.items.filter((i) => i.seatLabel !== null).map((i) => i.seatLabel).sort()).toEqual([
      'A-01',
      'A-02',
    ]);
  });

  it('rejects a second active PENDING order by the same buyer on the same event', async () => {
    const fixture = await createHybridEvent({ festivalQuota: 10 });
    const buyer = await createBuyerSession('hoard');

    const firstRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyer.cookie },
      payload: {
        eventId: fixture.event.id,
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 1 }],
      },
    });
    expect(firstRes.statusCode).toBe(201);
    const firstOrderId = firstRes.json<{ orderId: string }>().orderId;

    const secondRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyer.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: [fixture.seats[0]!.id],
      },
    });
    expect(secondRes.statusCode).toBe(409);
    const err = secondRes.json<{ code: string; activeOrderId?: string }>();
    expect(err.code).toBe('ACTIVE_PENDING_ORDER');
    expect(err.activeOrderId).toBe(firstOrderId);

    const activeRes = await app.inject({
      method: 'GET',
      url: `/api/orders/active?eventId=${fixture.event.id}`,
      headers: { cookie: buyer.cookie },
    });
    expect(activeRes.statusCode).toBe(200);
    expect(activeRes.json<{ order: { id: string } | null }>().order?.id).toBe(firstOrderId);
  });

  it('prevents overselling when 50 concurrent buyers race for 5 quota tickets', async () => {
    const fixture = await createHybridEvent({ festivalQuota: 5 });
    const buyers = await Promise.all(
      Array.from({ length: 50 }, (_, idx) => createBuyerSession(`race-${idx}`)),
    );

    seatUpdates.length = 0;
    const responses = await Promise.all(
      buyers.map((buyer) =>
        app.inject({
          method: 'POST',
          url: '/api/orders/reserve',
          headers: { cookie: buyer.cookie },
          payload: {
            eventId: fixture.event.id,
            quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 1 }],
          },
        }),
      ),
    );

    const createdCount = responses.filter((r) => r.statusCode === 201).length;
    const conflictCount = responses.filter((r) => r.statusCode === 409).length;
    expect(createdCount).toBe(5);
    expect(conflictCount).toBe(45);
    expect(seatUpdates).toHaveLength(5);

    const [tierRow] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(tierRow?.availableQuota).toBe(0);

    const eventOrders = await db
      .select()
      .from(orders)
      .where(and(eq(orders.eventId, fixture.event.id), eq(orders.status, 'PENDING')));
    expect(eventOrders).toHaveLength(5);
  });

  it('prevents deadlocks when concurrent buyers reserve crossed seat orders [A,B] vs [B,A]', async () => {
    const fixture = await createHybridEvent();
    const pairs = [
      [fixture.seats[0]!.id, fixture.seats[1]!.id],
      [fixture.seats[2]!.id, fixture.seats[3]!.id],
      [fixture.seats[4]!.id, fixture.seats[5]!.id],
      [fixture.seats[6]!.id, fixture.seats[7]!.id],
    ] as const;

    for (let i = 0; i < pairs.length; i += 1) {
      const [seatA, seatB] = pairs[i]!;
      const [buyer1, buyer2] = await Promise.all([
        createBuyerSession(`dl-${i}-a`),
        createBuyerSession(`dl-${i}-b`),
      ]);

      const [res1, res2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/orders/reserve',
          headers: { cookie: buyer1.cookie },
          payload: { eventId: fixture.event.id, seatIds: [seatA, seatB] },
        }),
        app.inject({
          method: 'POST',
          url: '/api/orders/reserve',
          headers: { cookie: buyer2.cookie },
          payload: { eventId: fixture.event.id, seatIds: [seatB, seatA] },
        }),
      ]);

      const statuses = [res1.statusCode, res2.statusCode].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const loser = res1.statusCode === 409 ? res1 : res2;
      const conflict = loser.json<{ code: string; unavailableSeatIds?: string[] }>();
      expect(conflict.unavailableSeatIds?.slice().sort()).toEqual([seatA, seatB].sort());
    }
  });

  it('sweeps expired orders and lazily reclaims expired holds before the worker runs', async () => {
    const fixture = await createHybridEvent({ festivalQuota: 3 });
    const buyerA = await createBuyerSession('exp-a');
    const buyerB = await createBuyerSession('exp-b');
    const buyerC = await createBuyerSession('exp-c');

    const seatA = fixture.seats[0]!.id;
    const seatB = fixture.seats[1]!.id;

    // Order 1 will be swept by sweepExpiredOrders.
    const order1Res = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyerA.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: [seatA],
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 2 }],
      },
    });
    expect(order1Res.statusCode).toBe(201);
    const order1Id = order1Res.json<{ orderId: string }>().orderId;

    const past = new Date(Date.now() - 60_000);
    await db.update(orders).set({ expiresAt: past }).where(eq(orders.id, order1Id));
    await db.update(seats).set({ heldUntil: past }).where(eq(seats.id, seatA));

    const sweptUpdates: SeatUpdatePayload[] = [];
    const sweptCount = await sweepExpiredOrders(db, (payload) => {
      sweptUpdates.push(payload);
    });
    expect(sweptCount).toBeGreaterThanOrEqual(1);

    const [order1Row] = await db.select().from(orders).where(eq(orders.id, order1Id));
    expect(order1Row?.status).toBe('EXPIRED');
    const [seatARow] = await db.select().from(seats).where(eq(seats.id, seatA));
    expect(seatARow?.status).toBe('AVAILABLE');
    expect(seatARow?.heldByOrderId).toBeNull();
    const [festAfterSweep] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(festAfterSweep?.availableQuota).toBe(3);
    expect(
      sweptUpdates.some(
        (u) =>
          u.eventId === fixture.event.id &&
          u.seats.some((s) => s.id === seatA && s.status === 'AVAILABLE'),
      ),
    ).toBe(true);

    // Order 2 will be lazily reclaimed by Buyer C before sweepExpiredOrders runs.
    const order2Res = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyerB.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: [seatB],
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 3 }],
      },
    });
    expect(order2Res.statusCode).toBe(201);
    const order2Id = order2Res.json<{ orderId: string }>().orderId;

    await db.update(orders).set({ expiresAt: past }).where(eq(orders.id, order2Id));
    await db.update(seats).set({ heldUntil: past }).where(eq(seats.id, seatB));

    const lazyRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyerC.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: [seatB],
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 3 }],
      },
    });
    expect(lazyRes.statusCode).toBe(201);
    const order3Id = lazyRes.json<{ orderId: string }>().orderId;

    const [order2Row] = await db.select().from(orders).where(eq(orders.id, order2Id));
    expect(order2Row?.status).toBe('EXPIRED');
    const [seatBRow] = await db.select().from(seats).where(eq(seats.id, seatB));
    expect(seatBRow?.status).toBe('HELD');
    expect(seatBRow?.heldByOrderId).toBe(order3Id);
    const [festAfterLazy] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(festAfterLazy?.availableQuota).toBe(0);

    // Same buyer can re-reserve on the same event after their own previous order expired.
    await db.update(orders).set({ expiresAt: past }).where(eq(orders.id, order3Id));
    await db.update(seats).set({ heldUntil: past }).where(eq(seats.id, seatB));
    const activeAfterExpiry = await app.inject({
      method: 'GET',
      url: `/api/orders/active?eventId=${fixture.event.id}`,
      headers: { cookie: buyerC.cookie },
    });
    expect(activeAfterExpiry.statusCode).toBe(200);
    expect(activeAfterExpiry.json<{ order: unknown }>().order).toBeNull();

    const buyerCReReserve = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyerC.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: [seatB],
      },
    });
    expect(buyerCReReserve.statusCode).toBe(201);

    // startExpiryWorker periodically sweeps and stops cleanly.
    const workerOrderId = buyerCReReserve.json<{ orderId: string }>().orderId;
    await db.update(orders).set({ expiresAt: past }).where(eq(orders.id, workerOrderId));
    await db.update(seats).set({ heldUntil: past }).where(eq(seats.id, seatB));

    const stop = startExpiryWorker(db, 40);
    await new Promise((resolve) => setTimeout(resolve, 140));
    await stop();

    const [workerOrderRow] = await db.select().from(orders).where(eq(orders.id, workerOrderId));
    expect(workerOrderRow?.status).toBe('EXPIRED');
  });

  it('allows owner to cancel PENDING order, releases inventory, and enforces ownership checks', async () => {
    const fixture = await createHybridEvent({ festivalQuota: 4 });
    const buyerA = await createBuyerSession('own-a');
    const buyerB = await createBuyerSession('own-b');
    const seatA = fixture.seats[0]!.id;

    const reserveRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyerA.cookie },
      payload: {
        eventId: fixture.event.id,
        seatIds: [seatA],
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 2 }],
      },
    });
    expect(reserveRes.statusCode).toBe(201);
    const orderId = reserveRes.json<{ orderId: string }>().orderId;

    const otherGetRes = await app.inject({
      method: 'GET',
      url: `/api/orders/${orderId}`,
      headers: { cookie: buyerB.cookie },
    });
    expect(otherGetRes.statusCode).toBe(403);

    const otherCancelRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${orderId}/cancel`,
      headers: { cookie: buyerB.cookie },
    });
    expect(otherCancelRes.statusCode).toBe(403);

    const missingGetRes = await app.inject({
      method: 'GET',
      url: `/api/orders/${crypto.randomUUID()}`,
      headers: { cookie: buyerA.cookie },
    });
    expect(missingGetRes.statusCode).toBe(404);

    const guestRes = await app.inject({
      method: 'GET',
      url: `/api/orders/${orderId}`,
    });
    expect(guestRes.statusCode).toBe(401);

    seatUpdates.length = 0;
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${orderId}/cancel`,
      headers: { cookie: buyerA.cookie },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json<{ status: string }>().status).toBe('CANCELLED');

    const [seatRow] = await db.select().from(seats).where(eq(seats.id, seatA));
    expect(seatRow?.status).toBe('AVAILABLE');
    expect(seatRow?.heldByOrderId).toBeNull();
    const [vipRow] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.vipTier.id));
    const [festRow] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(vipRow?.availableQuota).toBe(8);
    expect(festRow?.availableQuota).toBe(4);
    expect(seatUpdates).toHaveLength(1);
    expect(seatUpdates[0]?.seats).toEqual([{ id: seatA, status: 'AVAILABLE' }]);

    const cancelAgainRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${orderId}/cancel`,
      headers: { cookie: buyerA.cookie },
    });
    expect(cancelAgainRes.statusCode).toBe(409);

    const itemsAfter = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));
    expect(itemsAfter).toHaveLength(2);
  });

  it('rejects non-PUBLISHED events, reclaims orphaned HELD seats, and rate limits per buyer', async () => {
    const draftFixture = await createHybridEvent({ status: 'DRAFT' });
    const buyer = await createBuyerSession('guards');

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyer.cookie },
      payload: {
        eventId: draftFixture.event.id,
        quotaItems: [{ tierId: draftFixture.festivalTier.id, quantity: 1 }],
      },
    });
    expect(draftRes.statusCode).toBe(409);
    expect(draftRes.json<{ code: string }>().code).toBe('EVENT_NOT_AVAILABLE');

    const missingEventRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyer.cookie },
      payload: {
        eventId: crypto.randomUUID(),
        quotaItems: [{ tierId: draftFixture.festivalTier.id, quantity: 1 }],
      },
    });
    expect(missingEventRes.statusCode).toBe(404);

    // Orphaned HELD seat with no order ID should not double-count un-swept expired orders.
    const orphanFixture = await createHybridEvent({ festivalQuota: 2 });
    const orphanSeat = orphanFixture.seats[0]!;
    const expiredOrderSeat = orphanFixture.seats[2]!;
    const expHolder = await createBuyerSession('orphan-exp');
    const expOrderRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: expHolder.cookie },
      payload: {
        eventId: orphanFixture.event.id,
        seatIds: [expiredOrderSeat.id],
      },
    });
    expect(expOrderRes.statusCode).toBe(201);
    const expOrderId = expOrderRes.json<{ orderId: string }>().orderId;
    const past = new Date(Date.now() - 60_000);
    await db.update(orders).set({ expiresAt: past }).where(eq(orders.id, expOrderId));
    await db.update(seats).set({ heldUntil: past }).where(eq(seats.id, expiredOrderSeat.id));

    await db
      .update(seats)
      .set({
        status: 'HELD',
        heldByOrderId: null,
        heldUntil: past,
      })
      .where(eq(seats.id, orphanSeat.id));

    const reclaimRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyer.cookie },
      payload: {
        eventId: orphanFixture.event.id,
        seatIds: [orphanSeat.id],
      },
    });
    expect(reclaimRes.statusCode).toBe(201);
    const [vipAfterReclaim] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, orphanFixture.vipTier.id));
    expect(vipAfterReclaim?.availableQuota).toBe(6);

    await sweepExpiredOrders(db);
    const [vipAfterSweep] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, orphanFixture.vipTier.id));
    expect(vipAfterSweep?.availableQuota).toBe(7);

    // Per-buyer rate limit allows 20 calls/min and returns 429 on the 21st call.
    const spamBuyer = await createBuyerSession('ratelimit');
    let lastStatus = 0;
    let retryAfter: string | undefined;
    for (let i = 0; i < 21; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/orders/reserve',
        headers: { cookie: spamBuyer.cookie },
        payload: {
          eventId: orphanFixture.event.id,
          seatIds: [orphanFixture.seats[1]!.id],
        },
      });
      lastStatus = res.statusCode;
      if (i === 20) {
        retryAfter = res.headers['retry-after'] as string | undefined;
        expect(res.json<{ code: string }>().code).toBe('RATE_LIMITED');
      } else {
        expect([201, 409]).toContain(res.statusCode);
      }
    }
    expect(lastStatus).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it('lazily expires QUOTA-only orders via in-transaction shortQuotaTierIds path', async () => {
    const fixture = await createHybridEvent({ festivalQuota: 2 });
    const buyerA = await createBuyerSession('quota-exp-a');
    const buyerB = await createBuyerSession('quota-exp-b');

    const firstRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyerA.cookie },
      payload: {
        eventId: fixture.event.id,
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 2 }],
      },
    });
    expect(firstRes.statusCode).toBe(201);
    const firstOrderId = firstRes.json<{ orderId: string }>().orderId;

    await db
      .update(orders)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(orders.id, firstOrderId));

    const secondRes = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie: buyerB.cookie },
      payload: {
        eventId: fixture.event.id,
        quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 2 }],
      },
    });
    expect(secondRes.statusCode).toBe(201);

    const [firstOrderRow] = await db.select().from(orders).where(eq(orders.id, firstOrderId));
    expect(firstOrderRow?.status).toBe('EXPIRED');
    const [festRow] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(festRow?.availableQuota).toBe(0);
  });
});
