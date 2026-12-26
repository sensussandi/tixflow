import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { config, type AppConfig } from '../../config.js';
import { createDb, createPool, type Database } from '../../db/index.js';
import { runMigrations } from '../../db/migrate.js';
import { seedDatabase } from '../../db/seed.js';
import {
  events,
  orderItems,
  orders,
  seats,
  ticketTiers,
  tickets,
  users,
} from '../../db/schema.js';
import { createRedisClient } from '../../redis/index.js';
import { buildApp } from '../../app.js';

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  expect(setCookie).toBeDefined();
  const list = Array.isArray(setCookie) ? setCookie : [setCookie!];
  const tokenCookie = list.find((item) => item.startsWith('tixflow_token='));
  expect(tokenCookie).toBeDefined();
  return tokenCookie!.split(';')[0]!;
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

describe('Event catalog, detail, and organizer event management', () => {
  const pool = createPool(config.databaseUrl);
  const db: Database = createDb(pool);
  const redis = createRedisClient(config.redisUrl);

  const createdEventIds: string[] = [];
  const createdUserIds: string[] = [];

  let app: Awaited<ReturnType<typeof buildApp>>;
  let organizerCookie = '';
  let organizerUserId = '';
  let buyerCookie = '';
  let buyerUserId = '';

  beforeAll(async () => {
    await runMigrations(pool);
    await seedDatabase(db);

    app = await buildApp({ db, redis, config: makeTestConfig() });
    await app.ready();

    const orgAuth = await app.inject({ method: 'POST', url: '/api/auth/demo/organizer' });
    expect(orgAuth.statusCode).toBe(200);
    organizerCookie = extractCookieHeader(orgAuth.headers['set-cookie']);
    organizerUserId = orgAuth.json<{ user: { id: string } }>().user.id;

    const buyerAuth = await app.inject({ method: 'POST', url: '/api/auth/demo/buyer' });
    expect(buyerAuth.statusCode).toBe(201);
    buyerCookie = extractCookieHeader(buyerAuth.headers['set-cookie']);
    buyerUserId = buyerAuth.json<{ user: { id: string } }>().user.id;
    createdUserIds.push(buyerUserId);
  });

  afterAll(async () => {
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

  it('lists PUBLISHED and SOLD_OUT events, hides DRAFT, filters by q/category/status, and sorts', async () => {
    const tag = uniqueSuffix();

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Secret Draft ${tag}`,
        description: 'Hidden draft event that should never appear in public catalog.',
        category: 'SEMINAR',
        venueName: 'Hidden Hall',
        city: 'Surabaya',
        bannerUrl: '/banners/tech-summit.svg',
        startAt: '2027-06-01T10:00:00+07:00',
        endAt: '2027-06-01T15:00:00+07:00',
        venuePreset: 'OPEN_FIELD',
        status: 'DRAFT',
        tiers: [
          {
            zoneKey: 'festival',
            name: 'General Admission',
            type: 'QUOTA',
            priceIdr: 50_000,
            totalQuota: 40,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draftEvent = draftRes.json<{ event: { id: string; slug: string } }>().event;
    createdEventIds.push(draftEvent.id);

    const publishedRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Nebula Seminar ${tag}`,
        description: 'Public seminar event used to verify catalog filtering and sorting.',
        category: 'SEMINAR',
        venueName: 'Graha Tech',
        city: 'Yogyakarta',
        bannerUrl: '/banners/tech-summit.svg',
        startAt: '2027-07-10T09:00:00+07:00',
        endAt: '2027-07-10T17:00:00+07:00',
        venuePreset: 'OPEN_FIELD',
        status: 'PUBLISHED',
        tiers: [
          {
            zoneKey: 'festival',
            name: 'Standard Pass',
            type: 'QUOTA',
            priceIdr: 90_000,
            totalQuota: 50,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(publishedRes.statusCode).toBe(201);
    const publishedEvent = publishedRes.json<{ event: { id: string; slug: string } }>().event;
    createdEventIds.push(publishedEvent.id);

    const soldOutRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Nebula Soldout ${tag}`,
        description: 'Sold out event that must still appear in the active public catalog.',
        category: 'SEMINAR',
        venueName: 'Graha Arena',
        city: 'Yogyakarta',
        bannerUrl: '/banners/tech-summit.svg',
        startAt: '2027-07-12T09:00:00+07:00',
        endAt: '2027-07-12T17:00:00+07:00',
        venuePreset: 'OPEN_FIELD',
        status: 'PUBLISHED',
        tiers: [
          {
            zoneKey: 'festival',
            name: 'Standard Pass',
            type: 'QUOTA',
            priceIdr: 75_000,
            totalQuota: 20,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(soldOutRes.statusCode).toBe(201);
    const soldOutEvent = soldOutRes.json<{ event: { id: string; slug: string } }>().event;
    createdEventIds.push(soldOutEvent.id);

    await db
      .update(events)
      .set({ status: 'SOLD_OUT' })
      .where(eq(events.id, soldOutEvent.id));

    const endedRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Nebula Archived ${tag}`,
        description: 'Ended event that appears only under status=ended archive.',
        category: 'SEMINAR',
        venueName: 'Graha Lama',
        city: 'Yogyakarta',
        bannerUrl: '/banners/tech-summit.svg',
        startAt: '2027-01-10T09:00:00+07:00',
        endAt: '2027-01-10T17:00:00+07:00',
        venuePreset: 'OPEN_FIELD',
        status: 'PUBLISHED',
        tiers: [
          {
            zoneKey: 'festival',
            name: 'Archive Pass',
            type: 'QUOTA',
            priceIdr: 60_000,
            totalQuota: 30,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(endedRes.statusCode).toBe(201);
    const endedEvent = endedRes.json<{ event: { id: string; slug: string } }>().event;
    createdEventIds.push(endedEvent.id);

    const endPatchRes = await app.inject({
      method: 'PATCH',
      url: `/api/organizer/events/${endedEvent.id}`,
      headers: { cookie: organizerCookie },
      payload: { status: 'ENDED' },
    });
    expect(endPatchRes.statusCode).toBe(200);

    const reopenRes = await app.inject({
      method: 'PATCH',
      url: `/api/organizer/events/${endedEvent.id}`,
      headers: { cookie: organizerCookie },
      payload: { status: 'PUBLISHED' },
    });
    expect(reopenRes.statusCode).toBe(409);

    const activeRes = await app.inject({
      method: 'GET',
      url: `/api/events?q=${encodeURIComponent(tag)}&category=SEMINAR&sort=price`,
    });
    expect(activeRes.statusCode).toBe(200);
    const activeEvents = activeRes.json<{
      events: Array<{
        id: string;
        status: string;
        minPriceIdr: number;
        totalCapacity: number;
        availableCapacity: number;
      }>;
    }>().events;

    expect(activeEvents.map((e) => e.id)).toEqual([soldOutEvent.id, publishedEvent.id]);
    expect(activeEvents[0]?.minPriceIdr).toBe(75_000);
    expect(activeEvents[0]?.totalCapacity).toBe(20);
    expect(activeEvents[1]?.minPriceIdr).toBe(90_000);
    expect(activeEvents[1]?.totalCapacity).toBe(50);

    const dateFilteredRes = await app.inject({
      method: 'GET',
      url: `/api/events?q=${encodeURIComponent(tag)}&from=2027-07-11T00:00:00Z&to=2027-07-15T00:00:00Z`,
    });
    expect(dateFilteredRes.statusCode).toBe(200);
    expect(dateFilteredRes.json<{ events: Array<{ id: string }> }>().events.map((e) => e.id)).toEqual([
      soldOutEvent.id,
    ]);

    const endedListRes = await app.inject({
      method: 'GET',
      url: `/api/events?q=${encodeURIComponent(tag)}&status=ended`,
    });
    expect(endedListRes.statusCode).toBe(200);
    expect(endedListRes.json<{ events: Array<{ id: string }> }>().events.map((e) => e.id)).toEqual([
      endedEvent.id,
    ]);

    const draftGuestRes = await app.inject({
      method: 'GET',
      url: `/api/events/${draftEvent.slug}`,
    });
    expect(draftGuestRes.statusCode).toBe(404);

    const draftBuyerRes = await app.inject({
      method: 'GET',
      url: `/api/events/${draftEvent.slug}`,
      headers: { cookie: buyerCookie },
    });
    expect(draftBuyerRes.statusCode).toBe(404);

    const draftOrgRes = await app.inject({
      method: 'GET',
      url: `/api/events/${draftEvent.slug}`,
      headers: { cookie: organizerCookie },
    });
    expect(draftOrgRes.statusCode).toBe(200);
    expect(draftOrgRes.json<{ event: { id: string } }>().event.id).toBe(draftEvent.id);
  });

  it('returns tiers and seats with lazy expiry on GET /api/events/:slug', async () => {
    const tag = uniqueSuffix();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Theater Lazy Expiry ${tag}`,
        description: 'Seated theater event used to verify lazy expiry seat visibility.',
        category: 'THEATER',
        venueName: 'Studio One',
        city: 'Jakarta',
        bannerUrl: '/banners/intimate-theater.svg',
        startAt: '2027-08-05T19:00:00+07:00',
        endAt: '2027-08-05T21:00:00+07:00',
        venuePreset: 'INTIMATE_THEATER',
        status: 'PUBLISHED',
        tiers: [
          {
            zoneKey: 'vip_seated',
            name: 'VIP Seated',
            type: 'SEATED',
            priceIdr: 400_000,
            isActive: true,
            sortOrder: 1,
          },
          {
            zoneKey: 'regular_seated',
            name: 'Regular Seated',
            type: 'SEATED',
            priceIdr: 200_000,
            isActive: true,
            sortOrder: 2,
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const event = createRes.json<{ event: { id: string; slug: string } }>().event;
    createdEventIds.push(event.id);

    const eventSeats = await db
      .select()
      .from(seats)
      .where(eq(seats.eventId, event.id));
    expect(eventSeats).toHaveLength(40);

    const vipSeats = eventSeats.filter((s) => s.section === 'VIP');
    const expiredSeat = vipSeats[0]!;
    const activeHeldSeat = vipSeats[1]!;
    const soldSeat = vipSeats[2]!;

    await db
      .update(seats)
      .set({ status: 'HELD', heldUntil: new Date(Date.now() - 60_000) })
      .where(eq(seats.id, expiredSeat.id));
    await db
      .update(seats)
      .set({ status: 'HELD', heldUntil: new Date(Date.now() + 600_000) })
      .where(eq(seats.id, activeHeldSeat.id));
    await db
      .update(seats)
      .set({ status: 'SOLD' })
      .where(eq(seats.id, soldSeat.id));

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/events/${event.slug}`,
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json<{
      tiers: Array<{ zoneKey: string; totalQuota: number; availableQuota: number }>;
      seats: Array<{ id: string; effectiveStatus: string }>;
    }>();

    const byId = new Map(detail.seats.map((s) => [s.id, s.effectiveStatus]));
    expect(byId.get(expiredSeat.id)).toBe('AVAILABLE');
    expect(byId.get(activeHeldSeat.id)).toBe('HELD');
    expect(byId.get(soldSeat.id)).toBe('SOLD');

    const vipTier = detail.tiers.find((t) => t.zoneKey === 'vip_seated');
    expect(vipTier?.totalQuota).toBe(16);
    expect(vipTier?.availableQuota).toBe(14);
  });

  it('creates CONCERT_HALL (96 seats + standing) and OPEN_FIELD (0 seats), validates zoneKey, and enforces RBAC', async () => {
    const tag = uniqueSuffix();
    const concertPayload = {
      title: `Concert Hall Test ${tag}`,
      description: 'Hybrid concert hall event with 96 assigned seats and standing zone.',
      category: 'CONCERT',
      venueName: 'Main Hall',
      city: 'Jakarta',
      bannerUrl: '/banners/concert-hall.svg',
      startAt: '2027-09-01T19:00:00+07:00',
      endAt: '2027-09-01T22:00:00+07:00',
      venuePreset: 'CONCERT_HALL',
      status: 'PUBLISHED',
      tiers: [
        {
          zoneKey: 'vip_seated',
          name: 'VIP Seated',
          type: 'SEATED',
          priceIdr: 1_200_000,
          isActive: true,
          sortOrder: 1,
        },
        {
          zoneKey: 'tribune_seated',
          name: 'Tribune Seated',
          type: 'SEATED',
          priceIdr: 650_000,
          isActive: true,
          sortOrder: 2,
        },
        {
          zoneKey: 'festival_standing',
          name: 'Festival Standing',
          type: 'QUOTA',
          priceIdr: 450_000,
          totalQuota: 120,
          isActive: true,
          sortOrder: 3,
        },
      ],
    };

    const guestRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      payload: concertPayload,
    });
    expect(guestRes.statusCode).toBe(401);

    const buyerRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: buyerCookie },
      payload: concertPayload,
    });
    expect(buyerRes.statusCode).toBe(403);

    const concertRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: concertPayload,
    });
    expect(concertRes.statusCode).toBe(201);
    const concertBody = concertRes.json<{
      event: { id: string; slug: string };
      tiers: Array<{ zoneKey: string; totalQuota: number }>;
      seatCount: number;
    }>();
    createdEventIds.push(concertBody.event.id);
    expect(concertBody.seatCount).toBe(96);
    expect(concertBody.tiers.find((t) => t.zoneKey === 'vip_seated')?.totalQuota).toBe(36);
    expect(concertBody.tiers.find((t) => t.zoneKey === 'tribune_seated')?.totalQuota).toBe(60);
    expect(concertBody.tiers.find((t) => t.zoneKey === 'festival_standing')?.totalQuota).toBe(120);

    const concertSeats = await db
      .select()
      .from(seats)
      .where(eq(seats.eventId, concertBody.event.id));
    expect(concertSeats).toHaveLength(96);

    const openFieldRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Open Field Test ${tag}`,
        description: 'Quota-only outdoor festival with zero assigned seats.',
        category: 'FESTIVAL',
        venueName: 'City Park',
        city: 'Bandung',
        bannerUrl: '/banners/open-field.svg',
        startAt: '2027-09-10T15:00:00+07:00',
        endAt: '2027-09-10T23:00:00+07:00',
        venuePreset: 'OPEN_FIELD',
        status: 'PUBLISHED',
        tiers: [
          {
            zoneKey: 'early_bird',
            name: 'Early Bird',
            type: 'QUOTA',
            priceIdr: 200_000,
            totalQuota: 100,
            isActive: true,
            sortOrder: 1,
          },
          {
            zoneKey: 'festival',
            name: 'Festival',
            type: 'QUOTA',
            priceIdr: 350_000,
            totalQuota: 200,
            isActive: true,
            sortOrder: 2,
          },
        ],
      },
    });
    expect(openFieldRes.statusCode).toBe(201);
    const openFieldBody = openFieldRes.json<{ event: { id: string }; seatCount: number }>();
    createdEventIds.push(openFieldBody.event.id);
    expect(openFieldBody.seatCount).toBe(0);

    const invalidZoneRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        ...concertPayload,
        title: `Invalid Zone ${tag}`,
        tiers: [
          {
            zoneKey: 'nonexistent_zone',
            name: 'Fake Zone',
            type: 'QUOTA',
            priceIdr: 100_000,
            totalQuota: 10,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(invalidZoneRes.statusCode).toBe(400);

    const duplicateZoneRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        ...concertPayload,
        title: `Duplicate Zone ${tag}`,
        tiers: [
          {
            zoneKey: 'festival_standing',
            name: 'Standing A',
            type: 'QUOTA',
            priceIdr: 100_000,
            totalQuota: 10,
            isActive: true,
            sortOrder: 1,
          },
          {
            zoneKey: 'festival_standing',
            name: 'Standing B',
            type: 'QUOTA',
            priceIdr: 200_000,
            totalQuota: 20,
            isActive: true,
            sortOrder: 2,
          },
        ],
      },
    });
    expect(duplicateZoneRes.statusCode).toBe(400);
  });

  it('enforces post-sale edit guards on PATCH /api/organizer/events/:id', async () => {
    const tag = uniqueSuffix();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Post Sale Guard ${tag}`,
        description: 'Event used to verify post-sale edit protection rules.',
        category: 'CONCERT',
        venueName: 'Guard Hall',
        city: 'Jakarta',
        bannerUrl: '/banners/concert-hall.svg',
        startAt: '2027-10-01T19:00:00+07:00',
        endAt: '2027-10-01T22:00:00+07:00',
        venuePreset: 'CONCERT_HALL',
        status: 'PUBLISHED',
        tiers: [
          {
            zoneKey: 'vip_seated',
            name: 'VIP Seated',
            type: 'SEATED',
            priceIdr: 1_000_000,
            isActive: true,
            sortOrder: 1,
          },
          {
            zoneKey: 'festival_standing',
            name: 'Festival Standing',
            type: 'QUOTA',
            priceIdr: 400_000,
            totalQuota: 20,
            isActive: true,
            sortOrder: 2,
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<{
      event: { id: string };
      tiers: Array<{ id: string; zoneKey: string }>;
    }>();
    createdEventIds.push(created.event.id);
    const standingTier = created.tiers.find((t) => t.zoneKey === 'festival_standing')!;

    const [paidOrder] = await db
      .insert(orders)
      .values({
        orderCode: `TF-${tag.toUpperCase()}-1`,
        userId: buyerUserId,
        eventId: created.event.id,
        contactName: 'Buyer One',
        contactEmail: 'buyer1@test.tixflow.local',
        subtotalIdr: 2_000_000,
        serviceFeeIdr: 100_000,
        totalIdr: 2_100_000,
        status: 'PAID',
        expiresAt: new Date(Date.now() + 600_000),
        paidAt: new Date(),
      })
      .returning();

    await db.insert(orderItems).values({
      orderId: paidOrder!.id,
      tierId: standingTier.id,
      quantity: 5,
      unitPriceIdr: 400_000,
    });
    await db
      .update(ticketTiers)
      .set({ availableQuota: 15 })
      .where(eq(ticketTiers.id, standingTier.id));

    const changePresetRes = await app.inject({
      method: 'PATCH',
      url: `/api/organizer/events/${created.event.id}`,
      headers: { cookie: organizerCookie },
      payload: {
        venuePreset: 'OPEN_FIELD',
        tiers: [
          {
            zoneKey: 'festival',
            name: 'Festival',
            type: 'QUOTA',
            priceIdr: 300_000,
            totalQuota: 50,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(changePresetRes.statusCode).toBe(409);

    const lowerQuotaRes = await app.inject({
      method: 'PATCH',
      url: `/api/organizer/events/${created.event.id}`,
      headers: { cookie: organizerCookie },
      payload: {
        tiers: [
          {
            zoneKey: 'vip_seated',
            name: 'VIP Seated',
            type: 'SEATED',
            priceIdr: 1_000_000,
            isActive: true,
            sortOrder: 1,
          },
          {
            zoneKey: 'festival_standing',
            name: 'Festival Standing',
            type: 'QUOTA',
            priceIdr: 400_000,
            totalQuota: 4,
            isActive: true,
            sortOrder: 2,
          },
        ],
      },
    });
    expect(lowerQuotaRes.statusCode).toBe(409);

    const dropUsedTierRes = await app.inject({
      method: 'PATCH',
      url: `/api/organizer/events/${created.event.id}`,
      headers: { cookie: organizerCookie },
      payload: {
        tiers: [
          {
            zoneKey: 'vip_seated',
            name: 'VIP Seated',
            type: 'SEATED',
            priceIdr: 1_000_000,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(dropUsedTierRes.statusCode).toBe(409);

    const raiseQuotaRes = await app.inject({
      method: 'PATCH',
      url: `/api/organizer/events/${created.event.id}`,
      headers: { cookie: organizerCookie },
      payload: {
        title: `Post Sale Updated ${tag}`,
        tiers: [
          {
            zoneKey: 'vip_seated',
            name: 'VIP Seated',
            type: 'SEATED',
            priceIdr: 1_050_000,
            isActive: true,
            sortOrder: 1,
          },
          {
            zoneKey: 'festival_standing',
            name: 'Festival Standing',
            type: 'QUOTA',
            priceIdr: 420_000,
            totalQuota: 30,
            isActive: true,
            sortOrder: 2,
          },
        ],
      },
    });
    expect(raiseQuotaRes.statusCode).toBe(200);
    const updated = raiseQuotaRes.json<{
      event: { title: string };
      tiers: Array<{ zoneKey: string; totalQuota: number; availableQuota: number }>;
    }>();
    expect(updated.event.title).toBe(`Post Sale Updated ${tag}`);
    const updatedStanding = updated.tiers.find((t) => t.zoneKey === 'festival_standing');
    expect(updatedStanding?.totalQuota).toBe(30);
    expect(updatedStanding?.availableQuota).toBe(25);

    const deleteSoldRes = await app.inject({
      method: 'DELETE',
      url: `/api/organizer/events/${created.event.id}`,
      headers: { cookie: organizerCookie },
    });
    expect(deleteSoldRes.statusCode).toBe(409);

    const invalidIdRes = await app.inject({
      method: 'GET',
      url: '/api/organizer/events/not-a-uuid',
      headers: { cookie: organizerCookie },
    });
    expect(invalidIdRes.statusCode).toBe(400);
  });

  it('protects seeded demo events from deletion (403) and deletes unsold drafts', async () => {
    const [seeded] = await db
      .select()
      .from(events)
      .where(and(eq(events.isDemoProtected, true)))
      .limit(1);
    expect(seeded).toBeDefined();

    const deleteProtectedRes = await app.inject({
      method: 'DELETE',
      url: `/api/organizer/events/${seeded!.id}`,
      headers: { cookie: organizerCookie },
    });
    expect(deleteProtectedRes.statusCode).toBe(403);

    const tag = uniqueSuffix();
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `Deletable Draft ${tag}`,
        description: 'Unsold draft event that should be deleted cleanly.',
        category: 'SEMINAR',
        venueName: 'Small Room',
        city: 'Jakarta',
        bannerUrl: '/banners/tech-summit.svg',
        startAt: '2027-11-01T10:00:00+07:00',
        endAt: '2027-11-01T12:00:00+07:00',
        venuePreset: 'OPEN_FIELD',
        status: 'DRAFT',
        tiers: [
          {
            zoneKey: 'festival',
            name: 'Pass',
            type: 'QUOTA',
            priceIdr: 50_000,
            totalQuota: 10,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draftId = draftRes.json<{ event: { id: string } }>().event.id;

    const deleteDraftRes = await app.inject({
      method: 'DELETE',
      url: `/api/organizer/events/${draftId}`,
      headers: { cookie: organizerCookie },
    });
    expect(deleteDraftRes.statusCode).toBe(200);
    expect(deleteDraftRes.json()).toEqual({ ok: true });

    const [afterDelete] = await db.select().from(events).where(eq(events.id, draftId)).limit(1);
    expect(afterDelete).toBeUndefined();
  });

  it('excludes LATE_PAYMENT_REVIEW from confirmedGrossRevenueIdr in organizer KPI summary and detail', async () => {
    const tag = uniqueSuffix();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
      payload: {
        title: `KPI Event ${tag}`,
        description: 'Event used to verify organizer revenue KPI calculations.',
        category: 'CONCERT',
        venueName: 'KPI Hall',
        city: 'Jakarta',
        bannerUrl: '/banners/midnight-stage.svg',
        startAt: '2027-12-01T19:00:00+07:00',
        endAt: '2027-12-01T22:00:00+07:00',
        venuePreset: 'OPEN_FIELD',
        status: 'DRAFT',
        tiers: [
          {
            zoneKey: 'festival',
            name: 'Festival',
            type: 'QUOTA',
            priceIdr: 200_000,
            totalQuota: 50,
            isActive: true,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<{
      event: { id: string };
      tiers: Array<{ id: string }>;
    }>();
    createdEventIds.push(created.event.id);
    const tierId = created.tiers[0]!.id;

    const [paidOrder] = await db
      .insert(orders)
      .values({
        orderCode: `TF-${tag.toUpperCase()}-P`,
        userId: buyerUserId,
        eventId: created.event.id,
        contactName: 'Paid Buyer',
        contactEmail: 'paid@test.tixflow.local',
        subtotalIdr: 400_000,
        serviceFeeIdr: 20_000,
        totalIdr: 420_000,
        status: 'PAID',
        expiresAt: new Date(Date.now() + 600_000),
        paidAt: new Date(),
      })
      .returning();

    await db.insert(orderItems).values({
      orderId: paidOrder!.id,
      tierId,
      quantity: 2,
      unitPriceIdr: 200_000,
    });

    await db.insert(tickets).values([
      {
        orderId: paidOrder!.id,
        eventId: created.event.id,
        tierId,
        ownerName: 'Paid Buyer',
        ownerEmail: 'paid@test.tixflow.local',
        ticketCode: `TIX-${tag.slice(0, 4).toUpperCase()}-0001`,
        qrSignature: 'sig-1',
        status: 'CHECKED_IN',
        checkedInAt: new Date(),
        checkedInBy: organizerUserId,
      },
      {
        orderId: paidOrder!.id,
        eventId: created.event.id,
        tierId,
        ownerName: 'Paid Buyer',
        ownerEmail: 'paid@test.tixflow.local',
        ticketCode: `TIX-${tag.slice(0, 4).toUpperCase()}-0002`,
        qrSignature: 'sig-2',
        status: 'VALID',
      },
    ]);

    await db.insert(orders).values({
      orderCode: `TF-${tag.toUpperCase()}-L`,
      userId: buyerUserId,
      eventId: created.event.id,
      contactName: 'Late Buyer',
      contactEmail: 'late@test.tixflow.local',
      subtotalIdr: 600_000,
      serviceFeeIdr: 30_000,
      totalIdr: 630_000,
      status: 'LATE_PAYMENT_REVIEW',
      expiresAt: new Date(Date.now() - 60_000),
      paidAt: new Date(),
    });

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/organizer/events',
      headers: { cookie: organizerCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const kpiEvent = listRes
      .json<{
        events: Array<{
          id: string;
          status: string;
          soldCount: number;
          capacity: number;
          confirmedGrossRevenueIdr: number;
          checkedInCount: number;
          latePaymentReviewCount: number;
        }>;
      }>()
      .events.find((e) => e.id === created.event.id);

    expect(kpiEvent).toBeDefined();
    expect(kpiEvent?.status).toBe('DRAFT');
    expect(kpiEvent?.soldCount).toBe(2);
    expect(kpiEvent?.capacity).toBe(50);
    expect(kpiEvent?.confirmedGrossRevenueIdr).toBe(420_000);
    expect(kpiEvent?.checkedInCount).toBe(1);
    expect(kpiEvent?.latePaymentReviewCount).toBe(1);

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/organizer/events/${created.event.id}`,
      headers: { cookie: organizerCookie },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json<{
      event: { confirmedGrossRevenueIdr: number; latePaymentReviewCount: number };
      tiers: Array<{ id: string; soldCount: number; heldCount: number; availableQuota: number }>;
      orders: Array<{ status: string }>;
      tickets: Array<{ status: string }>;
    }>();
    expect(detail.event.confirmedGrossRevenueIdr).toBe(420_000);
    expect(detail.event.latePaymentReviewCount).toBe(1);
    expect(detail.tiers[0]?.soldCount).toBe(2);
    expect(detail.tiers[0]?.heldCount).toBe(0);
    expect(detail.orders.some((o) => o.status === 'LATE_PAYMENT_REVIEW')).toBe(true);
    expect(detail.tickets).toHaveLength(2);
  });
});
