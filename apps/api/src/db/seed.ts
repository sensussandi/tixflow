import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BANNER_PRESETS,
  generateSeatsFromPreset,
  type VenuePresetKey,
} from '@tixflow/shared';
import { config } from '../config.js';
import { createDb, createPool, type Database } from './index.js';
import { events, seats, ticketTiers, users } from './schema.js';

interface SeedTierSpec {
  zoneKey: string;
  name: string;
  type: 'QUOTA' | 'SEATED';
  priceIdr: number;
  quota?: number;
  sortOrder: number;
}

interface SeedEventSpec {
  slug: string;
  title: string;
  description: string;
  category: 'CONCERT' | 'FESTIVAL' | 'THEATER' | 'SEMINAR';
  venueName: string;
  city: string;
  bannerUrl: string;
  startAt: Date;
  endAt: Date;
  venuePreset: VenuePresetKey;
  tiers: SeedTierSpec[];
}

const SHOWCASE_EVENTS: SeedEventSpec[] = [
  {
    slug: 'aurora-symphony-night-2027',
    title: 'Aurora Symphony Night',
    description:
      'A hybrid orchestral and electronic concert combining reserved concert hall seating with a high-energy festival standing pit.',
    category: 'CONCERT',
    venueName: 'Jakarta Concert Hall',
    city: 'Jakarta',
    bannerUrl: BANNER_PRESETS[0]!.url,
    startAt: new Date('2027-02-14T19:00:00+07:00'),
    endAt: new Date('2027-02-14T22:30:00+07:00'),
    venuePreset: 'CONCERT_HALL',
    tiers: [
      {
        zoneKey: 'vip_seated',
        name: 'VIP Seated',
        type: 'SEATED',
        priceIdr: 1_250_000,
        sortOrder: 1,
      },
      {
        zoneKey: 'tribune_seated',
        name: 'Tribune Seated',
        type: 'SEATED',
        priceIdr: 650_000,
        sortOrder: 2,
      },
      {
        zoneKey: 'festival_standing',
        name: 'Festival Standing',
        type: 'QUOTA',
        priceIdr: 450_000,
        quota: 120,
        sortOrder: 3,
      },
    ],
  },
  {
    slug: 'glass-harbor-chamber-2027',
    title: 'Glass Harbor Chamber',
    description:
      'An intimate seated-only stage production featuring acoustic string arrangements and live storytelling.',
    category: 'THEATER',
    venueName: 'Teater Salihara',
    city: 'Jakarta',
    bannerUrl: BANNER_PRESETS[1]!.url,
    startAt: new Date('2027-03-06T19:30:00+07:00'),
    endAt: new Date('2027-03-06T21:45:00+07:00'),
    venuePreset: 'INTIMATE_THEATER',
    tiers: [
      {
        zoneKey: 'vip_seated',
        name: 'VIP Seated',
        type: 'SEATED',
        priceIdr: 450_000,
        sortOrder: 1,
      },
      {
        zoneKey: 'regular_seated',
        name: 'Regular Seated',
        type: 'SEATED',
        priceIdr: 250_000,
        sortOrder: 2,
      },
    ],
  },
  {
    slug: 'senja-open-air-festival-2027',
    title: 'Senja Open Air Festival',
    description:
      'A full-day outdoor indie music festival with tiered general admission quotas and zero assigned seating.',
    category: 'FESTIVAL',
    venueName: 'Lapangan Senayan Park',
    city: 'Bandung',
    bannerUrl: BANNER_PRESETS[2]!.url,
    startAt: new Date('2027-04-18T15:00:00+07:00'),
    endAt: new Date('2027-04-18T23:00:00+07:00'),
    venuePreset: 'OPEN_FIELD',
    tiers: [
      {
        zoneKey: 'early_bird',
        name: 'Early Bird',
        type: 'QUOTA',
        priceIdr: 200_000,
        quota: 100,
        sortOrder: 1,
      },
      {
        zoneKey: 'presale',
        name: 'Presale',
        type: 'QUOTA',
        priceIdr: 300_000,
        quota: 200,
        sortOrder: 2,
      },
      {
        zoneKey: 'festival',
        name: 'Festival',
        type: 'QUOTA',
        priceIdr: 400_000,
        quota: 300,
        sortOrder: 3,
      },
    ],
  },
];

export async function seedDatabase(database: Database): Promise<void> {
  const passwordHash = await bcrypt.hash(config.seedOrganizerPassword, 10);

  await database
    .insert(users)
    .values({
      name: 'Demo Organizer',
      email: config.seedOrganizerEmail,
      passwordHash,
      role: 'ORGANIZER',
      isEphemeral: false,
    })
    .onConflictDoNothing({ target: users.email });

  const [organizer] = await database
    .select()
    .from(users)
    .where(eq(users.email, config.seedOrganizerEmail))
    .limit(1);

  if (!organizer) {
    throw new Error(`Failed to resolve seeded organizer: ${config.seedOrganizerEmail}`);
  }

  for (const spec of SHOWCASE_EVENTS) {
    await database
      .insert(events)
      .values({
        organizerId: organizer.id,
        slug: spec.slug,
        title: spec.title,
        description: spec.description,
        category: spec.category,
        venueName: spec.venueName,
        city: spec.city,
        bannerUrl: spec.bannerUrl,
        startAt: spec.startAt,
        endAt: spec.endAt,
        venuePreset: spec.venuePreset,
        isDemoProtected: true,
        status: 'PUBLISHED',
      })
      .onConflictDoNothing({ target: events.slug });

    const [eventRow] = await database
      .select()
      .from(events)
      .where(eq(events.slug, spec.slug))
      .limit(1);

    if (!eventRow) {
      throw new Error(`Failed to resolve seeded event: ${spec.slug}`);
    }

    const activeSeatedZoneKeys = spec.tiers
      .filter((tier) => tier.type === 'SEATED')
      .map((tier) => tier.zoneKey);
    const generatedSeats = generateSeatsFromPreset(spec.venuePreset, activeSeatedZoneKeys);
    const seatCountsByZone = new Map<string, number>();

    for (const seat of generatedSeats) {
      seatCountsByZone.set(seat.zoneKey, (seatCountsByZone.get(seat.zoneKey) ?? 0) + 1);
    }

    for (const tierSpec of spec.tiers) {
      const totalQuota =
        tierSpec.type === 'SEATED'
          ? (seatCountsByZone.get(tierSpec.zoneKey) ?? 0)
          : (tierSpec.quota ?? 0);

      await database
        .insert(ticketTiers)
        .values({
          eventId: eventRow.id,
          name: tierSpec.name,
          zoneKey: tierSpec.zoneKey,
          type: tierSpec.type,
          priceIdr: tierSpec.priceIdr,
          totalQuota,
          availableQuota: totalQuota,
          isActive: true,
          sortOrder: tierSpec.sortOrder,
        })
        .onConflictDoNothing({
          target: [ticketTiers.eventId, ticketTiers.zoneKey],
        });
    }

    if (generatedSeats.length > 0) {
      const tierRows = await database
        .select()
        .from(ticketTiers)
        .where(eq(ticketTiers.eventId, eventRow.id));
      const tierIdByZone = new Map(tierRows.map((row) => [row.zoneKey, row.id]));

      const seatValues = generatedSeats.map((seat) => {
        const tierId = tierIdByZone.get(seat.zoneKey);
        if (!tierId) {
          throw new Error(`Missing tier for zone ${seat.zoneKey} on event ${spec.slug}`);
        }
        return {
          eventId: eventRow.id,
          tierId,
          section: seat.section,
          rowLabel: seat.rowLabel,
          seatNumber: seat.seatNumber,
          status: 'AVAILABLE' as const,
        };
      });

      await database
        .insert(seats)
        .values(seatValues)
        .onConflictDoNothing({
          target: [seats.eventId, seats.section, seats.rowLabel, seats.seatNumber],
        });
    }
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  const pool = createPool();
  const database = createDb(pool);
  seedDatabase(database)
    .then(() => {
      console.log('Seed completed.');
    })
    .catch((error) => {
      console.error('Seed failed:', error);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
