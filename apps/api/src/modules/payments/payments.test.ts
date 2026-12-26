import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { config, type AppConfig } from '../../config.js';
import { createDb, createPool, type Database } from '../../db/index.js';
import { runMigrations } from '../../db/migrate.js';
import {
  events,
  orderItems,
  orders,
  paymentWebhookLogs,
  seats,
  ticketTiers,
  users,
} from '../../db/schema.js';
import { AUTH_COOKIE_NAME, signAuthToken } from '../../plugins/auth.js';
import { createRedisClient } from '../../redis/index.js';
import { buildApp } from '../../app.js';
import { sweepExpiredOrders } from '../orders/expiry-worker.js';
import type { SeatUpdatePayload } from '../orders/types.js';
import { MidtransSnapAdapter } from './midtrans-adapter.js';
import { PaymentError, type PaymentProvider } from './provider.js';
import { processPaymentWebhook } from './webhook-service.js';

const TEST_SIMULATOR_SECRET = 'test-simulator-webhook-secret-12345';
const TEST_MIDTRANS_SERVER_KEY = 'SB-Mid-server-TestKey123456';

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...config,
    nodeEnv: 'test',
    enableDemoAuth: true,
    paymentProvider: 'simulator',
    simulatorWebhookSecret: TEST_SIMULATOR_SECRET,
    midtransServerKey: TEST_MIDTRANS_SERVER_KEY,
    midtransIsProduction: false,
    webOrigin: 'http://localhost:3000',
    ...overrides,
  };
}

function uniqueSuffix(): string {
  return crypto.randomUUID().slice(0, 8);
}

function signSimulator(rawBody: string, secret = TEST_SIMULATOR_SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

function signMidtrans(
  orderId: string,
  statusCode: string,
  grossAmount: string,
  serverKey = TEST_MIDTRANS_SERVER_KEY,
): string {
  return crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${serverKey}`, 'utf8')
    .digest('hex');
}

describe('2-Step Checkout, PaymentProvider Adapters & Idempotent Webhooks', () => {
  const pool = createPool(config.databaseUrl);
  const db: Database = createDb(pool);
  const redis = createRedisClient(config.redisUrl);
  const testConfig = makeTestConfig();

  const createdEventIds: string[] = [];
  const createdUserIds: string[] = [];
  const seatUpdates: SeatUpdatePayload[] = [];
  const paidHookCalls: Array<{ orderId: string; orderCode: string }> = [];

  let app: Awaited<ReturnType<typeof buildApp>>;
  let midtransApp: Awaited<ReturnType<typeof buildApp>>;
  let organizerId = '';
  let organizerCookie = '';
  let sharedPasswordHash = '';

  async function createBuyerSession(label: string): Promise<{
    userId: string;
    email: string;
    name: string;
    cookie: string;
  }> {
    const suffix = crypto.randomUUID();
    const email = `pay-test-${label}-${suffix}@test.tixflow.local`;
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
        slug: `pay-hybrid-${tag}`,
        title: `Pay Hybrid ${tag}`,
        description: 'Hybrid test event for payment and webhook tests.',
        category: 'CONCERT',
        venueName: 'Test Arena',
        city: 'Jakarta',
        bannerUrl: '/banners/concert-hall.svg',
        startAt: new Date('2027-10-01T12:00:00Z'),
        endAt: new Date('2027-10-01T15:00:00Z'),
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
        zoneKey: 'festival_ga',
        type: 'QUOTA',
        priceIdr: 200_000,
        totalQuota: 10,
        availableQuota: 10,
        isActive: true,
        sortOrder: 2,
      })
      .returning();

    const insertedSeats = await db
      .insert(seats)
      .values([1, 2, 3, 4].map((num) => ({
        eventId: event!.id,
        tierId: vipTier!.id,
        section: 'VIP',
        rowLabel: 'A',
        seatNumber: num,
        status: 'AVAILABLE' as const,
      })))
      .returning();

    return {
      event: event!,
      vipTier: vipTier!,
      festivalTier: festivalTier!,
      seats: insertedSeats,
    };
  }

  async function reserveSeats(
    cookie: string,
    eventId: string,
    seatIds: string[],
    quotaItems: Array<{ tierId: string; quantity: number }> = [],
  ) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders/reserve',
      headers: { cookie },
      payload: { eventId, seatIds, quotaItems },
    });
    expect(res.statusCode).toBe(201);
    return res.json<{
      orderId: string;
      orderCode: string;
      expiresAt: string;
      totalIdr: number;
    }>();
  }

  beforeAll(async () => {
    await runMigrations(pool);
    sharedPasswordHash = await bcrypt.hash('TestPass123!', 4);

    const orgEmail = `pay-org-${crypto.randomUUID()}@test.tixflow.local`;
    const [org] = await db
      .insert(users)
      .values({
        name: 'Payment Organizer',
        email: orgEmail,
        passwordHash: sharedPasswordHash,
        role: 'ORGANIZER',
        isEphemeral: true,
      })
      .returning();
    organizerId = org!.id;
    createdUserIds.push(organizerId);

    const orgToken = await signAuthToken(
      {
        id: org!.id,
        email: org!.email,
        name: org!.name,
        role: org!.role,
        isEphemeral: org!.isEphemeral,
      },
      testConfig,
    );
    organizerCookie = `${AUTH_COOKIE_NAME}=${orgToken}`;

    app = await buildApp({
      db,
      redis,
      config: testConfig,
      onSeatUpdate: async (payload) => {
        seatUpdates.push(payload);
      },
      onOrderPaid: async (_tx, order) => {
        paidHookCalls.push({ orderId: order.id, orderCode: order.orderCode });
      },
    });
    await app.ready();

    midtransApp = await buildApp({
      db,
      redis,
      config: makeTestConfig({ paymentProvider: 'midtrans' }),
      onSeatUpdate: async (payload) => {
        seatUpdates.push(payload);
      },
      onOrderPaid: async (_tx, order) => {
        paidHookCalls.push({ orderId: order.id, orderCode: order.orderCode });
      },
    });
    await midtransApp.ready();
  });

  beforeEach(() => {
    seatUpdates.length = 0;
    paidHookCalls.length = 0;
  });

  afterAll(async () => {
    await midtransApp.close();
    await app.close();

    if (createdEventIds.length > 0) {
      const testOrders = await db
        .select({ id: orders.id })
        .from(orders)
        .where(inArray(orders.eventId, createdEventIds));
      const orderIds = testOrders.map((o) => o.id);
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

  it('returns 410 Gone and releases seats/quota when paying an expired order', async () => {
    const buyer = await createBuyerSession('stale');
    const fixture = await createHybridEvent();
    const targetSeat = fixture.seats[0]!;

    const order = await reserveSeats(buyer.cookie, fixture.event.id, [targetSeat.id], [
      { tierId: fixture.festivalTier.id, quantity: 2 },
    ]);
    seatUpdates.length = 0;

    await db
      .update(orders)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(orders.id, order.orderId));

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderId}/pay`,
      headers: { cookie: buyer.cookie },
      payload: {
        contactName: 'Stale Buyer',
        contactEmail: 'stale.buyer@example.com',
      },
    });

    expect(payRes.statusCode).toBe(410);

    const [updatedOrder] = await db.select().from(orders).where(eq(orders.id, order.orderId));
    expect(updatedOrder?.status).toBe('EXPIRED');

    const [seatRow] = await db.select().from(seats).where(eq(seats.id, targetSeat.id));
    expect(seatRow?.status).toBe('AVAILABLE');
    expect(seatRow?.heldByOrderId).toBeNull();

    const [festRow] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(festRow?.availableQuota).toBe(10);

    expect(
      seatUpdates.some(
        (u) =>
          u.eventId === fixture.event.id &&
          u.seats.some((s) => s.id === targetSeat.id && s.status === 'AVAILABLE'),
      ),
    ).toBe(true);
  });

  it('returns 401 when unauthenticated and 403 when paying another user order', async () => {
    const buyerA = await createBuyerSession('owner');
    const buyerB = await createBuyerSession('other');
    const fixture = await createHybridEvent();

    const orderA = await reserveSeats(buyerA.cookie, fixture.event.id, [fixture.seats[0]!.id]);

    const unauthRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${orderA.orderId}/pay`,
      payload: {
        contactName: 'No Auth',
        contactEmail: 'noauth@example.com',
      },
    });
    expect(unauthRes.statusCode).toBe(401);

    const crossRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${orderA.orderId}/pay`,
      headers: { cookie: buyerB.cookie },
      payload: {
        contactName: 'Intruder',
        contactEmail: 'intruder@example.com',
      },
    });
    expect(crossRes.statusCode).toBe(403);
  });

  it('idempotently returns the same payment session and persists contact details', async () => {
    const buyer = await createBuyerSession('idem-pay');
    const fixture = await createHybridEvent();
    const order = await reserveSeats(buyer.cookie, fixture.event.id, [fixture.seats[0]!.id]);

    const firstRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderId}/pay`,
      headers: { cookie: buyer.cookie },
      payload: {
        contactName: 'Andi Wijaya',
        contactEmail: 'ANDI@Example.com',
      },
    });
    expect(firstRes.statusCode).toBe(200);
    const firstBody = firstRes.json<{
      orderId: string;
      paymentProvider: string;
      paymentRef: string;
      paymentUrl: string;
    }>();
    expect(firstBody.orderId).toBe(order.orderId);
    expect(firstBody.paymentProvider).toBe('simulator');
    expect(firstBody.paymentRef).toBe(`SIM-${order.orderCode}`);
    expect(firstBody.paymentUrl).toBe(`http://localhost:3000/mock-pay/SIM-${order.orderCode}`);

    const secondRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderId}/pay`,
      headers: { cookie: buyer.cookie },
      payload: {
        contactName: 'Andi Updated',
        contactEmail: 'andi.updated@example.com',
      },
    });
    expect(secondRes.statusCode).toBe(200);
    const secondBody = secondRes.json<typeof firstBody>();
    expect(secondBody.paymentRef).toBe(firstBody.paymentRef);
    expect(secondBody.paymentUrl).toBe(firstBody.paymentUrl);

    const sessionRes = await app.inject({
      method: 'GET',
      url: `/api/simulator/sessions/${firstBody.paymentRef}`,
      headers: { cookie: buyer.cookie },
    });
    expect(sessionRes.statusCode).toBe(200);
    const sessionBody = sessionRes.json<{
      orderCode: string;
      totalIdr: number;
      status: string;
      expiresAt: string;
      contactName: string;
      contactEmail: string;
      lastProviderEventId: string | null;
    }>();
    expect(sessionBody.orderCode).toBe(order.orderCode);
    expect(sessionBody.totalIdr).toBe(order.totalIdr);
    expect(sessionBody.status).toBe('PENDING');
    expect(sessionBody.contactName).toBe('Andi Updated');
    expect(sessionBody.contactEmail).toBe('andi.updated@example.com');
    expect(sessionBody.lastProviderEventId).toBeNull();
  });

  it('verifies Simulator HMAC signature, transitions to PAID once, and handles duplicate webhooks idempotently', async () => {
    const buyer = await createBuyerSession('sim-paid');
    const fixture = await createHybridEvent();
    const targetSeat = fixture.seats[0]!;
    const order = await reserveSeats(buyer.cookie, fixture.event.id, [targetSeat.id]);

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderId}/pay`,
      headers: { cookie: buyer.cookie },
      payload: { contactName: 'Sim Buyer', contactEmail: 'sim@example.com' },
    });
    const { paymentRef } = payRes.json<{ paymentRef: string }>();
    seatUpdates.length = 0;

    const payload = {
      provider_event_id: `sim-evt-${crypto.randomUUID()}`,
      order_code: order.orderCode,
      event_type: 'payment.succeeded',
      outcome: 'PAID',
    };
    const rawBody = JSON.stringify(payload);

    const badSigRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment/simulator',
      headers: {
        'content-type': 'application/json',
        'x-simulator-signature': 'deadbeef',
      },
      payload: rawBody,
    });
    expect(badSigRes.statusCode).toBe(401);
    expect(paidHookCalls).toHaveLength(0);

    const validRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment/simulator',
      headers: {
        'content-type': 'application/json',
        'x-simulator-signature': signSimulator(rawBody),
      },
      payload: rawBody,
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.json()).toMatchObject({ ok: true, idempotent: false, orderStatus: 'PAID' });

    const [paidOrder] = await db.select().from(orders).where(eq(orders.id, order.orderId));
    expect(paidOrder?.status).toBe('PAID');
    expect(paidOrder?.paidAt).not.toBeNull();

    const [soldSeat] = await db.select().from(seats).where(eq(seats.id, targetSeat.id));
    expect(soldSeat?.status).toBe('SOLD');
    expect(soldSeat?.heldUntil).toBeNull();

    expect(paidHookCalls).toHaveLength(1);
    expect(paidHookCalls[0]?.orderId).toBe(order.orderId);
    expect(
      seatUpdates.some(
        (u) =>
          u.eventId === fixture.event.id &&
          u.seats.some((s) => s.id === targetSeat.id && s.status === 'SOLD'),
      ),
    ).toBe(true);

    seatUpdates.length = 0;

    // Duplicate raw webhook with same provider_event_id.
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment/simulator',
      headers: {
        'content-type': 'application/json',
        'x-simulator-signature': signSimulator(rawBody),
      },
      payload: rawBody,
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json()).toMatchObject({ ok: true, idempotent: true });
    expect(paidHookCalls).toHaveLength(1);
    expect(seatUpdates).toHaveLength(0);

    // Duplicate via simulator trigger endpoint reuses lastProviderEventId.
    const sessionRes = await app.inject({
      method: 'GET',
      url: `/api/simulator/sessions/${paymentRef}`,
      headers: { cookie: buyer.cookie },
    });
    expect(sessionRes.json<{ lastProviderEventId: string }>().lastProviderEventId).toBe(
      payload.provider_event_id,
    );

    const triggerDupRes = await app.inject({
      method: 'POST',
      url: '/api/simulator/trigger',
      headers: { cookie: buyer.cookie },
      payload: { paymentRef, action: 'duplicate' },
    });
    expect(triggerDupRes.statusCode).toBe(200);
    expect(triggerDupRes.json()).toMatchObject({
      idempotent: true,
      orderStatus: 'PAID',
      providerEventId: payload.provider_event_id,
    });
    expect(paidHookCalls).toHaveLength(1);
  });

  it('releases seats and quota on simulator failed and expired triggers', async () => {
    const buyer = await createBuyerSession('sim-fail-exp');
    const fixture = await createHybridEvent();

    const failOrder = await reserveSeats(buyer.cookie, fixture.event.id, [fixture.seats[0]!.id], [
      { tierId: fixture.festivalTier.id, quantity: 3 },
    ]);
    const failPay = await app.inject({
      method: 'POST',
      url: `/api/orders/${failOrder.orderId}/pay`,
      headers: { cookie: buyer.cookie },
      payload: { contactName: 'Fail Buyer', contactEmail: 'fail@example.com' },
    });
    const { paymentRef: failRef } = failPay.json<{ paymentRef: string }>();

    const failTrigger = await app.inject({
      method: 'POST',
      url: '/api/simulator/trigger',
      headers: { cookie: buyer.cookie },
      payload: { paymentRef: failRef, action: 'failed' },
    });
    expect(failTrigger.statusCode).toBe(200);
    expect(failTrigger.json()).toMatchObject({ idempotent: false, orderStatus: 'FAILED' });

    const [seat0] = await db.select().from(seats).where(eq(seats.id, fixture.seats[0]!.id));
    expect(seat0?.status).toBe('AVAILABLE');
    const [festAfterFail] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.id, fixture.festivalTier.id));
    expect(festAfterFail?.availableQuota).toBe(10);

    const expOrder = await reserveSeats(buyer.cookie, fixture.event.id, [fixture.seats[1]!.id]);
    const expPay = await app.inject({
      method: 'POST',
      url: `/api/orders/${expOrder.orderId}/pay`,
      headers: { cookie: buyer.cookie },
      payload: { contactName: 'Exp Buyer', contactEmail: 'exp@example.com' },
    });
    const { paymentRef: expRef } = expPay.json<{ paymentRef: string }>();

    const expTrigger = await app.inject({
      method: 'POST',
      url: '/api/simulator/trigger',
      headers: { cookie: buyer.cookie },
      payload: { paymentRef: expRef, action: 'expired' },
    });
    expect(expTrigger.statusCode).toBe(200);
    expect(expTrigger.json()).toMatchObject({ idempotent: false, orderStatus: 'EXPIRED' });

    const [seat1] = await db.select().from(seats).where(eq(seats.id, fixture.seats[1]!.id));
    expect(seat1?.status).toBe('AVAILABLE');
  });

  it('requires authentication and ownership on simulator session and trigger routes', async () => {
    const buyerA = await createBuyerSession('sim-auth-a');
    const buyerB = await createBuyerSession('sim-auth-b');
    const fixture = await createHybridEvent();
    const order = await reserveSeats(buyerA.cookie, fixture.event.id, [fixture.seats[0]!.id]);

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderId}/pay`,
      headers: { cookie: buyerA.cookie },
      payload: { contactName: 'Owner A', contactEmail: 'ownera@example.com' },
    });
    const { paymentRef } = payRes.json<{ paymentRef: string }>();

    expect(
      (await app.inject({ method: 'GET', url: `/api/simulator/sessions/${paymentRef}` })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/simulator/sessions/${paymentRef}`,
          headers: { cookie: buyerB.cookie },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/simulator/trigger',
          payload: { paymentRef, action: 'success' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/simulator/trigger',
          headers: { cookie: buyerB.cookie },
          payload: { paymentRef, action: 'success' },
        })
      ).statusCode,
    ).toBe(403);
    expect(paidHookCalls).toHaveLength(0);
  });

  it('returns 404 for inactive provider webhooks and refuses cross-provider order mutation', async () => {
    const buyer = await createBuyerSession('cross-provider');
    const fixture = await createHybridEvent();
    const targetSeat = fixture.seats[0]!;
    const order = await reserveSeats(buyer.cookie, fixture.event.id, [targetSeat.id]);

    await app.inject({
      method: 'POST',
      url: `/api/orders/${order.orderId}/pay`,
      headers: { cookie: buyer.cookie },
      payload: { contactName: 'Sim Owner', contactEmail: 'simowner@example.com' },
    });

    const inactiveMidtrans = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment/midtrans',
      payload: {},
    });
    expect(inactiveMidtrans.statusCode).toBe(404);

    const inactiveSim = await midtransApp.inject({
      method: 'POST',
      url: '/api/webhooks/payment/simulator',
      payload: {},
    });
    expect(inactiveSim.statusCode).toBe(404);

    // Order is bound to simulator; a valid Midtrans webhook must be logged PROVIDER_MISMATCH and ignored.
    const midtransAdapter = new MidtransSnapAdapter({ serverKey: TEST_MIDTRANS_SERVER_KEY });
    const txId = `mt-mismatch-${crypto.randomUUID()}`;
    const grossAmount = `${order.totalIdr}.00`;
    const body = {
      order_id: order.orderCode,
      status_code: '200',
      gross_amount: grossAmount,
      transaction_id: txId,
      transaction_status: 'settlement',
      signature_key: signMidtrans(order.orderCode, '200', grossAmount),
    };
    const result = await processPaymentWebhook({
      db,
      provider: midtransAdapter,
      headers: {},
      rawBody: JSON.stringify(body),
      parsedBody: body,
      onOrderPaid: async (_tx, paidOrder) => {
        paidHookCalls.push({ orderId: paidOrder.id, orderCode: paidOrder.orderCode });
      },
    });
    expect(result.webhookStatus).toBe('PROVIDER_MISMATCH');
    expect(result.orderStatus).toBe('PENDING');
    expect(paidHookCalls).toHaveLength(0);

    const [logRow] = await db
      .select()
      .from(paymentWebhookLogs)
      .where(
        and(
          eq(paymentWebhookLogs.provider, 'midtrans'),
          eq(paymentWebhookLogs.idempotencyKey, `${txId}:settlement`),
        ),
      );
    expect(logRow?.resultStatus).toBe('PROVIDER_MISMATCH');

    const [seatRow] = await db.select().from(seats).where(eq(seats.id, targetSeat.id));
    expect(seatRow?.status).toBe('HELD');
  });

  it('verifies Midtrans SHA-512 signature, gross_amount, and stores composite idempotency key', async () => {
    const buyer = await createBuyerSession('midtrans');
    const fixture = await createHybridEvent();
    const targetSeat = fixture.seats[0]!;
    const order = await reserveSeats(buyer.cookie, fixture.event.id, [targetSeat.id]);

    const txId = `mt-tx-${crypto.randomUUID()}`;
    const grossAmount = `${order.totalIdr}.00`;
    const statusCode = '200';
    const validSignature = signMidtrans(order.orderCode, statusCode, grossAmount);

    const tamperedBody = {
      order_id: order.orderCode,
      status_code: statusCode,
      gross_amount: grossAmount,
      transaction_id: txId,
      transaction_status: 'settlement',
      fraud_status: 'accept',
      signature_key: 'f'.repeat(128),
    };
    const tamperedRes = await midtransApp.inject({
      method: 'POST',
      url: '/api/webhooks/payment/midtrans',
      payload: tamperedBody,
    });
    expect(tamperedRes.statusCode).toBe(401);
    expect(paidHookCalls).toHaveLength(0);

    // Mismatched amount with valid signature must log AMOUNT_MISMATCH without settling.
    const wrongAmount = '1000.00';
    const wrongAmountRes = await midtransApp.inject({
      method: 'POST',
      url: '/api/webhooks/payment/midtrans',
      payload: {
        order_id: order.orderCode,
        status_code: statusCode,
        gross_amount: wrongAmount,
        transaction_id: `mt-amt-${crypto.randomUUID()}`,
        transaction_status: 'settlement',
        fraud_status: 'accept',
        signature_key: signMidtrans(order.orderCode, statusCode, wrongAmount),
      },
    });
    expect(wrongAmountRes.statusCode).toBe(200);
    expect(wrongAmountRes.json()).toMatchObject({
      ok: true,
      idempotent: false,
      webhookStatus: 'AMOUNT_MISMATCH',
      orderStatus: 'PENDING',
    });
    expect(paidHookCalls).toHaveLength(0);

    const validBody = {
      ...tamperedBody,
      signature_key: validSignature,
    };
    const validRes = await midtransApp.inject({
      method: 'POST',
      url: '/api/webhooks/payment/midtrans',
      payload: validBody,
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.json()).toMatchObject({ ok: true, idempotent: false, orderStatus: 'PAID' });

    const [logRow] = await db
      .select()
      .from(paymentWebhookLogs)
      .where(
        and(
          eq(paymentWebhookLogs.provider, 'midtrans'),
          eq(paymentWebhookLogs.idempotencyKey, `${txId}:settlement`),
        ),
      );
    expect(logRow?.idempotencyKey).toBe(`${txId}:settlement`);

    const [soldSeat] = await db.select().from(seats).where(eq(seats.id, targetSeat.id));
    expect(soldSeat?.status).toBe('SOLD');
    expect(paidHookCalls).toHaveLength(1);

    // Repeat same Midtrans notification -> idempotent 200.
    const dupRes = await midtransApp.inject({
      method: 'POST',
      url: '/api/webhooks/payment/midtrans',
      payload: validBody,
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json()).toMatchObject({ ok: true, idempotent: true });
    expect(paidHookCalls).toHaveLength(1);
  });

  it('builds Midtrans Snap createSession payload with Basic Auth, timeout signal, and custom_expiry and maps webhook statuses', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          token: 'snap-token-abc',
          redirect_url: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/snap-token-abc',
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      ),
    );
    const adapter = new MidtransSnapAdapter({
      serverKey: TEST_MIDTRANS_SERVER_KEY,
      isProduction: false,
      fetchFn: fetchMock,
    });

    const expiresAt = new Date(Date.now() + 8.2 * 60_000);
    const session = await adapter.createSession({
      orderId: crypto.randomUUID(),
      orderCode: 'TF-UNIT12345',
      totalIdr: 525_000,
      contactName: 'Sari Dewi',
      contactEmail: 'sari@example.com',
      expiresAt,
    });
    expect(session).toEqual({
      paymentRef: 'snap-token-abc',
      paymentUrl: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/snap-token-abc',
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe('https://app.sandbox.midtrans.com/snap/v1/transactions');
    expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
    const authHeader = (calledInit?.headers as Record<string, string>).Authorization;
    expect(authHeader).toBe(
      `Basic ${Buffer.from(`${TEST_MIDTRANS_SERVER_KEY}:`).toString('base64')}`,
    );
    const sentBody = JSON.parse(String(calledInit?.body));
    expect(sentBody.transaction_details).toEqual({
      order_id: 'TF-UNIT12345',
      gross_amount: 525_000,
    });
    expect(sentBody.customer_details).toEqual({
      first_name: 'Sari Dewi',
      email: 'sari@example.com',
    });
    expect(sentBody.custom_expiry.unit).toBe('minute');
    expect(sentBody.custom_expiry.duration).toBeGreaterThanOrEqual(8);
    expect(sentBody.custom_expiry.duration).toBeLessThanOrEqual(9);

    expect(
      adapter.parseWebhook({
        order_id: 'TF-UNIT12345',
        status_code: '200',
        gross_amount: '525000.00',
        transaction_status: 'capture',
        fraud_status: 'accept',
        signature_key: 'abc',
      }),
    ).toEqual({
      idempotencyKey: 'TF-UNIT12345:capture:accept:200',
      orderCode: 'TF-UNIT12345',
      outcome: 'PAID',
      eventType: 'capture',
      amountIdr: 525_000,
    });

    const challengeParsed = adapter.parseWebhook({
      order_id: 'TF-UNIT12345',
      status_code: '200',
      gross_amount: '525000.00',
      transaction_id: 'tx-2',
      transaction_status: 'capture',
      fraud_status: 'challenge',
      signature_key: 'abc',
    });
    expect(challengeParsed.outcome).toBe('IGNORED');
    expect(challengeParsed.idempotencyKey).toBe('tx-2:capture:challenge');

    const followUpAccept = adapter.parseWebhook({
      order_id: 'TF-UNIT12345',
      status_code: '200',
      gross_amount: '525000.00',
      transaction_id: 'tx-2',
      transaction_status: 'capture',
      fraud_status: 'accept',
      signature_key: 'abc',
    });
    expect(followUpAccept.outcome).toBe('PAID');
    expect(followUpAccept.idempotencyKey).toBe('tx-2:capture:accept');

    expect(() =>
      adapter.parseWebhook({
        order_id: 'TF-UNIT12345',
        status_code: '200',
        gross_amount: '525000.50',
        transaction_id: 'tx-frac',
        transaction_status: 'settlement',
        signature_key: 'abc',
      }),
    ).toThrow(PaymentError);

    expect(
      adapter.parseWebhook({
        order_id: 'TF-UNIT12345',
        status_code: '202',
        gross_amount: '525000.00',
        transaction_id: 'tx-3',
        transaction_status: 'expire',
        signature_key: 'abc',
      }).outcome,
    ).toBe('EXPIRED');

    expect(
      adapter.parseWebhook({
        order_id: 'TF-UNIT12345',
        status_code: '202',
        gross_amount: '525000.00',
        transaction_id: 'tx-4',
        transaction_status: 'deny',
        signature_key: 'abc',
      }).outcome,
    ).toBe('FAILED');
  });

  it('returns the persisted session when a concurrent /pay call loses a createSession error race', async () => {
    const buyer = await createBuyerSession('pay-race');
    const fixture = await createHybridEvent();
    const order = await reserveSeats(buyer.cookie, fixture.event.id, [fixture.seats[0]!.id]);

    let callCount = 0;
    let bothInCreateSession!: () => void;
    const bothEnteredPromise = new Promise<void>((resolve) => {
      bothInCreateSession = resolve;
    });
    let releaseSecond!: () => void;
    const secondReady = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });

    const racingProvider: PaymentProvider = {
      name: 'simulator',
      createSession: async (input) => {
        callCount += 1;
        if (callCount === 1) {
          await bothEnteredPromise;
          return {
            paymentRef: `SIM-${input.orderCode}`,
            paymentUrl: `http://localhost:3000/mock-pay/SIM-${input.orderCode}`,
          };
        }
        bothInCreateSession();
        await secondReady;
        throw new PaymentError(502, 'PAYMENT_PROVIDER_ERROR', 'Simulated transient failure');
      },
      verifyWebhook: () => ({ valid: false }),
      parseWebhook: () => {
        throw new PaymentError(400, 'INVALID_WEBHOOK_PAYLOAD', 'Not used');
      },
    };

    const raceApp = await buildApp({
      db,
      redis,
      config: testConfig,
      paymentProviders: { simulator: racingProvider },
    });
    await raceApp.ready();

    try {
      const firstPromise = raceApp.inject({
        method: 'POST',
        url: `/api/orders/${order.orderId}/pay`,
        headers: { cookie: buyer.cookie },
        payload: { contactName: 'Race Buyer', contactEmail: 'race@example.com' },
      });
      const secondPromise = raceApp.inject({
        method: 'POST',
        url: `/api/orders/${order.orderId}/pay`,
        headers: { cookie: buyer.cookie },
        payload: { contactName: 'Race Buyer', contactEmail: 'race@example.com' },
      });

      const firstRes = await firstPromise;
      expect(firstRes.statusCode).toBe(200);
      releaseSecond();

      const secondRes = await secondPromise;
      expect(secondRes.statusCode).toBe(200);
      expect(secondRes.json()).toEqual(firstRes.json());
      expect(callCount).toBe(2);
    } finally {
      await raceApp.close();
    }
  });

  it('transitions late PAID webhook on EXPIRED order to LATE_PAYMENT_REVIEW, protects new holder, excludes revenue, and resolves offline', async () => {
    const buyerA = await createBuyerSession('late-a');
    const buyerB = await createBuyerSession('late-b');
    const fixture = await createHybridEvent();
    const contestedSeat = fixture.seats[0]!;

    const orderA = await reserveSeats(buyerA.cookie, fixture.event.id, [contestedSeat.id]);
    await db
      .update(orders)
      .set({ expiresAt: sql`now() - interval '2 minutes'` })
      .where(eq(orders.id, orderA.orderId));

    const expiredCount = await sweepExpiredOrders(db);
    expect(expiredCount).toBeGreaterThanOrEqual(1);

    const [expiredA] = await db.select().from(orders).where(eq(orders.id, orderA.orderId));
    expect(expiredA?.status).toBe('EXPIRED');

    // Buyer B reserves the exact same seat.
    const orderB = await reserveSeats(buyerB.cookie, fixture.event.id, [contestedSeat.id]);
    seatUpdates.length = 0;

    // Late PAID webhook arrives for Order A.
    const latePayload = {
      provider_event_id: `late-evt-${crypto.randomUUID()}`,
      order_code: orderA.orderCode,
      event_type: 'payment.succeeded',
      outcome: 'PAID',
    };
    const lateRaw = JSON.stringify(latePayload);
    const lateRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment/simulator',
      headers: {
        'content-type': 'application/json',
        'x-simulator-signature': signSimulator(lateRaw),
      },
      payload: lateRaw,
    });
    expect(lateRes.statusCode).toBe(200);
    expect(lateRes.json()).toMatchObject({
      ok: true,
      idempotent: false,
      orderStatus: 'LATE_PAYMENT_REVIEW',
    });

    const [reviewOrderA] = await db.select().from(orders).where(eq(orders.id, orderA.orderId));
    expect(reviewOrderA?.status).toBe('LATE_PAYMENT_REVIEW');
    expect(paidHookCalls).toHaveLength(0);
    expect(seatUpdates).toHaveLength(0);

    // Buyer B's seat hold must remain untouched.
    const [seatRow] = await db.select().from(seats).where(eq(seats.id, contestedSeat.id));
    expect(seatRow?.status).toBe('HELD');
    expect(seatRow?.heldByOrderId).toBe(orderB.orderId);

    // Organizer KPI excludes LATE_PAYMENT_REVIEW from confirmedGrossRevenueIdr.
    const kpiRes = await app.inject({
      method: 'GET',
      url: `/api/organizer/events/${fixture.event.id}`,
      headers: { cookie: organizerCookie },
    });
    expect(kpiRes.statusCode).toBe(200);
    const kpiBody = kpiRes.json<{
      event: { confirmedGrossRevenueIdr: number; latePaymentReviewCount: number };
    }>();
    expect(kpiBody.event.confirmedGrossRevenueIdr).toBe(0);
    expect(kpiBody.event.latePaymentReviewCount).toBe(1);

    // RBAC: buyer cannot resolve late payment.
    const buyerResolveRes = await app.inject({
      method: 'POST',
      url: `/api/organizer/orders/${orderA.orderId}/resolve-late-payment`,
      headers: { cookie: buyerA.cookie },
      payload: { resolutionNote: 'Attempting unauthorized resolve' },
    });
    expect(buyerResolveRes.statusCode).toBe(403);

    // Organizer resolves late payment offline.
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/api/organizer/orders/${orderA.orderId}/resolve-late-payment`,
      headers: { cookie: organizerCookie },
      payload: { resolutionNote: 'Refunded manually via bank transfer #RF-001' },
    });
    expect(resolveRes.statusCode).toBe(200);
    const resolvedBody = resolveRes.json<{
      order: { status: string; resolutionNote: string; resolvedAt: string | null };
    }>();
    expect(resolvedBody.order.status).toBe('RESOLVED_OFFLINE');
    expect(resolvedBody.order.resolutionNote).toBe('Refunded manually via bank transfer #RF-001');
    expect(resolvedBody.order.resolvedAt).not.toBeNull();

    // Second resolve attempt fails with 409.
    const secondResolveRes = await app.inject({
      method: 'POST',
      url: `/api/organizer/orders/${orderA.orderId}/resolve-late-payment`,
      headers: { cookie: organizerCookie },
      payload: { resolutionNote: 'Duplicate resolve attempt' },
    });
    expect(secondResolveRes.statusCode).toBe(409);
  });

  it('transitions an unswept past-expiry PENDING order to LATE_PAYMENT_REVIEW and releases seats on late PAID webhook', async () => {
    const buyer = await createBuyerSession('unswept-late');
    const fixture = await createHybridEvent();
    const targetSeat = fixture.seats[0]!;

    const order = await reserveSeats(buyer.cookie, fixture.event.id, [targetSeat.id]);
    await db
      .update(orders)
      .set({ expiresAt: sql`now() - interval '30 seconds'` })
      .where(eq(orders.id, order.orderId));

    const payload = {
      provider_event_id: `unswept-evt-${crypto.randomUUID()}`,
      order_code: order.orderCode,
      event_type: 'payment.succeeded',
      outcome: 'PAID',
    };
    const rawBody = JSON.stringify(payload);
    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/payment/simulator',
      headers: {
        'content-type': 'application/json',
        'x-simulator-signature': signSimulator(rawBody),
      },
      payload: rawBody,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      idempotent: false,
      orderStatus: 'LATE_PAYMENT_REVIEW',
    });

    const [updatedOrder] = await db.select().from(orders).where(eq(orders.id, order.orderId));
    expect(updatedOrder?.status).toBe('LATE_PAYMENT_REVIEW');
    expect(paidHookCalls).toHaveLength(0);

    const [seatRow] = await db.select().from(seats).where(eq(seats.id, targetSeat.id));
    expect(seatRow?.status).toBe('AVAILABLE');
    expect(seatRow?.heldByOrderId).toBeNull();
  });
});
