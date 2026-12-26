import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { config, type AppConfig } from '../../config.js';
import { createDb, createPool, type Database } from '../../db/index.js';
import { runMigrations } from '../../db/migrate.js';
import { events, orders, seats, ticketTiers, tickets, users } from '../../db/schema.js';
import { AUTH_COOKIE_NAME, signAuthToken } from '../../plugins/auth.js';
import { createRedisClient } from '../../redis/index.js';
import { buildApp } from '../../app.js';
import { createSeatPubSub } from './pubsub.js';
import { sweepExpiredOrders } from '../orders/expiry-worker.js';
import type { SeatUpdatePayload } from '../orders/types.js';

interface ParsedSseEvent {
  event: string;
  data: unknown;
  receivedAt: number;
}

interface SnapshotPayload {
  eventId: string;
  seats: Array<{
    id: string;
    tierId: string;
    section: string;
    rowLabel: string;
    seatNumber: number;
    effectiveStatus: 'AVAILABLE' | 'HELD' | 'SOLD';
  }>;
  tiers: Array<{
    id: string;
    name: string;
    type: 'QUOTA' | 'SEATED';
    availableQuota: number;
    totalQuota: number;
  }>;
  serverTime: string;
}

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

class SseTestClient {
  private readonly controller = new AbortController();
  private readonly queue: ParsedSseEvent[] = [];
  private readonly waiters: Array<(item: ParsedSseEvent) => void> = [];
  private readLoopPromise: Promise<void> | null = null;
  public response!: Response;

  async connect(url: string, headers: Record<string, string> = {}): Promise<void> {
    this.response = await fetch(url, {
      headers,
      signal: this.controller.signal,
    });
    if (!this.response.ok || !this.response.body) {
      return;
    }

    const reader = this.response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    this.readLoopPromise = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

          let boundaryIdx = buffer.indexOf('\n\n');
          while (boundaryIdx !== -1) {
            const rawFrame = buffer.slice(0, boundaryIdx);
            buffer = buffer.slice(boundaryIdx + 2);
            this.handleFrame(rawFrame);
            boundaryIdx = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Ignore AbortError when client disconnects cleanly.
      }
    })();
  }

  private handleFrame(rawFrame: string): void {
    const lines = rawFrame.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith(':') || line.trim().length === 0) {
        continue;
      }
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }

    if (dataLines.length === 0) {
      return;
    }

    const parsed: ParsedSseEvent = {
      event: eventName,
      data: JSON.parse(dataLines.join('\n')),
      receivedAt: performance.now(),
    };

    const waiter = this.waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      this.queue.push(parsed);
    }
  }

  async nextEvent(timeoutMs = 2000): Promise<ParsedSseEvent> {
    const queued = this.queue.shift();
    if (queued) {
      return queued;
    }

    return new Promise<ParsedSseEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onEvent);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for SSE event`));
      }, timeoutMs);

      const onEvent = (item: ParsedSseEvent) => {
        clearTimeout(timer);
        resolve(item);
      };

      this.waiters.push(onEvent);
    });
  }

  async close(): Promise<void> {
    this.controller.abort();
    await this.readLoopPromise;
  }
}

describe('Real-time seat sync via Redis Pub/Sub and SSE', () => {
  const pool = createPool(config.databaseUrl);
  const db: Database = createDb(pool);
  const redis = createRedisClient(config.redisUrl);
  const testConfig = makeTestConfig();

  const createdEventIds: string[] = [];
  const createdUserIds: string[] = [];

  let app: Awaited<ReturnType<typeof buildApp>>;
  let baseUrl = '';
  let organizerId = '';
  let organizerCookie = '';
  let sharedPasswordHash = '';

  async function createBuyerSession(label: string): Promise<{ userId: string; cookie: string }> {
    const suffix = crypto.randomUUID();
    const email = `sse-test-${label}-${suffix}@test.tixflow.local`;
    const [created] = await db
      .insert(users)
      .values({
        name: `SSE Buyer ${label}`,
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

  async function createHybridEvent(status: 'DRAFT' | 'PUBLISHED' = 'PUBLISHED') {
    const tag = uniqueSuffix();
    const [event] = await db
      .insert(events)
      .values({
        organizerId,
        slug: `sse-hybrid-${tag}`,
        title: `SSE Hybrid ${tag}`,
        description: 'Hybrid test event for SSE real-time sync.',
        category: 'CONCERT',
        venueName: 'Live Arena',
        city: 'Jakarta',
        bannerUrl: '/banners/concert-hall.svg',
        startAt: new Date('2027-10-01T12:00:00Z'),
        endAt: new Date('2027-10-01T15:00:00Z'),
        venuePreset: 'INTIMATE_THEATER',
        status,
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
        totalQuota: 6,
        availableQuota: 6,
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
        priceIdr: 200_000,
        totalQuota: 10,
        availableQuota: 10,
        isActive: true,
        sortOrder: 2,
      })
      .returning();

    const insertedSeats = await db
      .insert(seats)
      .values(
        Array.from({ length: 6 }, (_, idx) => ({
          eventId: event!.id,
          tierId: vipTier!.id,
          section: 'VIP',
          rowLabel: 'A',
          seatNumber: idx + 1,
          status: 'AVAILABLE' as const,
        })),
      )
      .returning();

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
        name: 'SSE Test Organizer',
        email: `sse-org-${uniqueSuffix()}@test.tixflow.local`,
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

    app = await buildApp({ db, redis, config: testConfig });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = address;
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

  it('streams initial snapshot and delivers reserve and cancel updates within 500ms', async () => {
    const fixture = await createHybridEvent('PUBLISHED');
    const buyer = await createBuyerSession('reserve-cancel');
    const selectedSeatIds = [fixture.seats[0]!.id, fixture.seats[1]!.id];

    const sseClient = new SseTestClient();
    await sseClient.connect(`${baseUrl}/api/events/${fixture.event.id}/stream`, {
      Origin: testConfig.webOrigin,
    });

    try {
      expect(sseClient.response.status).toBe(200);
      expect(sseClient.response.headers.get('content-type')).toContain('text/event-stream');
      expect(sseClient.response.headers.get('cache-control')).toContain('no-cache');
      expect(sseClient.response.headers.get('access-control-allow-origin')).toBe(
        testConfig.webOrigin,
      );
      expect(sseClient.response.headers.get('access-control-allow-credentials')).toBe('true');

      const snapshotFrame = await sseClient.nextEvent(1500);
      expect(snapshotFrame.event).toBe('snapshot');
      const snapshot = snapshotFrame.data as SnapshotPayload;
      expect(snapshot.eventId).toBe(fixture.event.id);
      expect(snapshot.seats).toHaveLength(6);
      expect(snapshot.seats.every((s) => s.effectiveStatus === 'AVAILABLE')).toBe(true);
      expect(snapshot.tiers.find((t) => t.id === fixture.vipTier.id)?.availableQuota).toBe(6);
      expect(snapshot.tiers.find((t) => t.id === fixture.festivalTier.id)?.availableQuota).toBe(10);
      expect(Date.parse(snapshot.serverTime)).not.toBeNaN();

      const reserveStart = performance.now();
      const reserveRes = await fetch(`${baseUrl}/api/orders/reserve`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: buyer.cookie,
        },
        body: JSON.stringify({
          eventId: fixture.event.id,
          seatIds: selectedSeatIds,
          quotaItems: [{ tierId: fixture.festivalTier.id, quantity: 2 }],
        }),
      });
      expect(reserveRes.status).toBe(201);
      const { orderId } = (await reserveRes.json()) as { orderId: string };

      const holdFrame = await sseClient.nextEvent(500);
      expect(holdFrame.event).toBe('update');
      expect(holdFrame.receivedAt - reserveStart).toBeLessThan(500);
      const holdPayload = holdFrame.data as SeatUpdatePayload;
      expect(holdPayload.eventId).toBe(fixture.event.id);
      expect(holdPayload.seats).toEqual(
        expect.arrayContaining(selectedSeatIds.map((id) => ({ id, status: 'HELD' }))),
      );
      expect(holdPayload.tiers).toEqual(
        expect.arrayContaining([
          { id: fixture.vipTier.id, availableQuota: 4 },
          { id: fixture.festivalTier.id, availableQuota: 8 },
        ]),
      );

      const cancelStart = performance.now();
      const cancelRes = await fetch(`${baseUrl}/api/orders/${orderId}/cancel`, {
        method: 'POST',
        headers: {
          cookie: buyer.cookie,
        },
      });
      expect(cancelRes.status).toBe(200);

      const releaseFrame = await sseClient.nextEvent(500);
      expect(releaseFrame.event).toBe('update');
      expect(releaseFrame.receivedAt - cancelStart).toBeLessThan(500);
      const releasePayload = releaseFrame.data as SeatUpdatePayload;
      expect(releasePayload.eventId).toBe(fixture.event.id);
      expect(releasePayload.seats).toEqual(
        expect.arrayContaining(selectedSeatIds.map((id) => ({ id, status: 'AVAILABLE' }))),
      );
      expect(releasePayload.tiers).toEqual(
        expect.arrayContaining([
          { id: fixture.vipTier.id, availableQuota: 6 },
          { id: fixture.festivalTier.id, availableQuota: 10 },
        ]),
      );
    } finally {
      await sseClient.close();
    }
  });

  it('validates UUIDs and hides DRAFT events unless requested by ORGANIZER', async () => {
    const draftFixture = await createHybridEvent('DRAFT');
    const buyer = await createBuyerSession('draft-viewer');

    const badUuidRes = await fetch(`${baseUrl}/api/events/not-a-uuid/stream`);
    expect(badUuidRes.status).toBe(400);

    const missingRes = await fetch(`${baseUrl}/api/events/${crypto.randomUUID()}/stream`);
    expect(missingRes.status).toBe(404);

    const buyerDraftRes = await fetch(`${baseUrl}/api/events/${draftFixture.event.id}/stream`, {
      headers: { cookie: buyer.cookie },
    });
    expect(buyerDraftRes.status).toBe(404);

    const orgClient = new SseTestClient();
    await orgClient.connect(`${baseUrl}/api/events/${draftFixture.event.id}/stream`, {
      cookie: organizerCookie,
    });
    try {
      expect(orgClient.response.status).toBe(200);
      const snapshotFrame = await orgClient.nextEvent(1500);
      expect(snapshotFrame.event).toBe('snapshot');
      expect((snapshotFrame.data as SnapshotPayload).eventId).toBe(draftFixture.event.id);
    } finally {
      await orgClient.close();
    }
  });

  it('ref-counts shared Redis subscriptions across multiple clients and propagates expiry worker sweeps', async () => {
    const fixture = await createHybridEvent('PUBLISHED');
    const buyer = await createBuyerSession('multi-client');
    const staleSeatId = fixture.seats[4]!.id;

    // Simulate an expired HELD seat so the snapshot applies lazy expiry visibility.
    await db
      .update(seats)
      .set({
        status: 'HELD',
        heldUntil: new Date(Date.now() - 30_000),
      })
      .where(eq(seats.id, staleSeatId));

    const clientA = new SseTestClient();
    const clientB = new SseTestClient();
    await clientA.connect(`${baseUrl}/api/events/${fixture.event.id}/stream`);
    await clientB.connect(`${baseUrl}/api/events/${fixture.event.id}/stream`);

    try {
      const snapA = (await clientA.nextEvent(1500)).data as SnapshotPayload;
      const snapB = (await clientB.nextEvent(1500)).data as SnapshotPayload;
      expect(snapA.seats.find((s) => s.id === staleSeatId)?.effectiveStatus).toBe('AVAILABLE');
      expect(snapB.seats.find((s) => s.id === staleSeatId)?.effectiveStatus).toBe('AVAILABLE');

      // Disconnect client A and confirm client B still receives updates on the shared channel.
      await clientA.close();

      const targetSeatId = fixture.seats[0]!.id;
      const reserveRes = await fetch(`${baseUrl}/api/orders/reserve`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: buyer.cookie,
        },
        body: JSON.stringify({
          eventId: fixture.event.id,
          seatIds: [targetSeatId],
        }),
      });
      expect(reserveRes.status).toBe(201);
      const { orderId } = (await reserveRes.json()) as { orderId: string };

      const holdOnB = await clientB.nextEvent(500);
      expect(holdOnB.event).toBe('update');
      expect((holdOnB.data as SeatUpdatePayload).seats).toEqual([
        { id: targetSeatId, status: 'HELD' },
      ]);

      // Backdate order expiry and run sweepExpiredOrders with app.publishSeatUpdate.
      await db
        .update(orders)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(orders.id, orderId));

      const sweptCount = await sweepExpiredOrders(db, app.publishSeatUpdate);
      expect(sweptCount).toBeGreaterThanOrEqual(1);

      const expiredOnB = await clientB.nextEvent(500);
      expect(expiredOnB.event).toBe('update');
      expect((expiredOnB.data as SeatUpdatePayload).seats).toEqual([
        { id: targetSeatId, status: 'AVAILABLE' },
      ]);
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });

  it('catches Redis publish errors without crashing callers and closes active SSE streams on server shutdown', async () => {
    const loggedErrors: unknown[] = [];
    const brokenPublisher = {
      publish: async () => {
        throw new Error('Redis connection lost');
      },
    } as unknown as ReturnType<typeof createRedisClient>;

    const pubsub = createSeatPubSub(testConfig.redisUrl, brokenPublisher, {
      error: (err) => loggedErrors.push(err),
    });

    await expect(
      pubsub.publish({
        eventId: crypto.randomUUID(),
        seats: [],
        tiers: [],
        timestamp: new Date().toISOString(),
      }),
    ).resolves.toBeUndefined();
    expect(loggedErrors).toHaveLength(1);
    await pubsub.close();

    // Verify buildApp with an open SSE connection shuts down immediately on app.close().
    const fixture = await createHybridEvent('PUBLISHED');
    const tempApp = await buildApp({ db, config: testConfig });
    const tempAddress = await tempApp.listen({ port: 0, host: '127.0.0.1' });

    const client = new SseTestClient();
    await client.connect(`${tempAddress}/api/events/${fixture.event.id}/stream`);
    try {
      const snap = await client.nextEvent(1500);
      expect(snap.event).toBe('snapshot');
      await expect(tempApp.close()).resolves.toBeUndefined();
    } finally {
      await client.close();
    }
  });
});
