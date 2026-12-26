import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { createDb, createPool, type Database } from './index.js';
import { runMigrations } from './migrate.js';
import { seedDatabase } from './seed.js';
import { events, orders, seats, ticketTiers, users } from './schema.js';
import { config } from '../config.js';

function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string') {
    return direct;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') {
      return causeCode;
    }
  }
  return undefined;
}

describe('DB schema, constraints, and seedDatabase', () => {
  const pool = createPool(config.databaseUrl);
  const db: Database = createDb(pool);
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await runMigrations(pool);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db.delete(orders).where(inArray(orders.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await pool.end();
  });

  it('idempotently seeds 1 demo organizer and 3 protected showcase events', async () => {
    await seedDatabase(db);
    await seedDatabase(db);

    const organizerRows = await db
      .select()
      .from(users)
      .where(eq(users.email, config.seedOrganizerEmail));
    expect(organizerRows).toHaveLength(1);
    expect(organizerRows[0]?.role).toBe('ORGANIZER');

    const protectedEvents = await db
      .select()
      .from(events)
      .where(eq(events.isDemoProtected, true));
    expect(protectedEvents).toHaveLength(3);

    const eventModes = await Promise.all(
      protectedEvents.map(async (event) => {
        const tiers = await db
          .select()
          .from(ticketTiers)
          .where(eq(ticketTiers.eventId, event.id));
        const eventSeats = await db
          .select()
          .from(seats)
          .where(eq(seats.eventId, event.id));
        const hasSeated = tiers.some((tier) => tier.type === 'SEATED');
        const hasQuota = tiers.some((tier) => tier.type === 'QUOTA');
        return {
          slug: event.slug,
          preset: event.venuePreset,
          hasSeated,
          hasQuota,
          seatCount: eventSeats.length,
        };
      }),
    );

    const hybrid = eventModes.find((item) => item.hasSeated && item.hasQuota);
    const seatedOnly = eventModes.find((item) => item.hasSeated && !item.hasQuota);
    const quotaOnly = eventModes.find((item) => !item.hasSeated && item.hasQuota);

    expect(hybrid).toBeDefined();
    expect(hybrid?.preset).toBe('CONCERT_HALL');
    expect(hybrid?.seatCount).toBe(96);

    expect(seatedOnly).toBeDefined();
    expect(seatedOnly?.preset).toBe('INTIMATE_THEATER');
    expect(seatedOnly?.seatCount).toBe(40);

    expect(quotaOnly).toBeDefined();
    expect(quotaOnly?.preset).toBe('OPEN_FIELD');
    expect(quotaOnly?.seatCount).toBe(0);
  });

  it('rejects available_quota < 0 via CHECK constraint', async () => {
    const [tier] = await db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.type, 'QUOTA'))
      .limit(1);
    expect(tier).toBeDefined();

    let capturedError: unknown;
    try {
      await db
        .update(ticketTiers)
        .set({ availableQuota: -1 })
        .where(eq(ticketTiers.id, tier!.id));
    } catch (error) {
      capturedError = error;
    }

    expect(capturedError).toBeDefined();
    expect(extractPgErrorCode(capturedError)).toBe('23514');
  });

  it('enforces partial unique index for one PENDING order per (user_id, event_id)', async () => {
    const [event] = await db
      .select()
      .from(events)
      .where(eq(events.isDemoProtected, true))
      .limit(1);
    expect(event).toBeDefined();

    const suffix = crypto.randomUUID().slice(0, 8);
    const [buyer] = await db
      .insert(users)
      .values({
        name: 'Constraint Test Buyer',
        email: `constraint-${suffix}@test.tixflow.local`,
        passwordHash: 'hashed-password-placeholder',
        role: 'BUYER',
        isEphemeral: true,
      })
      .returning();
    expect(buyer).toBeDefined();
    createdUserIds.push(buyer!.id);

    const makeOrderValues = (status: 'PENDING' | 'EXPIRED' | 'PAID') => ({
      orderCode: `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      userId: buyer!.id,
      eventId: event!.id,
      contactName: buyer!.name,
      contactEmail: buyer!.email,
      subtotalIdr: 200_000,
      serviceFeeIdr: 10_000,
      totalIdr: 210_000,
      status,
      expiresAt: sql`NOW() + INTERVAL '10 minutes'`,
    });

    const [firstOrder] = await db
      .insert(orders)
      .values(makeOrderValues('PENDING'))
      .returning();
    expect(firstOrder).toBeDefined();

    let duplicatePendingError: unknown;
    try {
      await db.insert(orders).values(makeOrderValues('PENDING'));
    } catch (error) {
      duplicatePendingError = error;
    }
    expect(duplicatePendingError).toBeDefined();
    expect(extractPgErrorCode(duplicatePendingError)).toBe('23505');

    await db
      .update(orders)
      .set({ status: 'EXPIRED' })
      .where(eq(orders.id, firstOrder!.id));

    const [secondOrder] = await db
      .insert(orders)
      .values(makeOrderValues('PENDING'))
      .returning();
    expect(secondOrder).toBeDefined();

    await db
      .update(orders)
      .set({ status: 'PAID', paidAt: new Date() })
      .where(eq(orders.id, secondOrder!.id));

    const [thirdOrder] = await db
      .insert(orders)
      .values(makeOrderValues('PENDING'))
      .returning();
    expect(thirdOrder).toBeDefined();
  });
});
