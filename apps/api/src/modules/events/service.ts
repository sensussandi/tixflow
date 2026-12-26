import crypto from 'node:crypto';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import {
  VENUE_PRESETS,
  generateSeatsFromPreset,
  type CreateEventInput,
  type EventCategory,
  type EventStatus,
  type EventTierInput,
  type SeatStatus,
  type UpdateEventInput,
  type VenuePresetKey,
} from '@tixflow/shared';
import type { Database } from '../../db/index.js';
import {
  events,
  orderItems,
  orders,
  seats,
  ticketTiers,
  tickets,
} from '../../db/schema.js';

type DbExecutor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;
type EventRow = typeof events.$inferSelect;
type TierRow = typeof ticketTiers.$inferSelect;

const ALLOWED_STATUS_TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  DRAFT: ['DRAFT', 'PUBLISHED'],
  PUBLISHED: ['PUBLISHED', 'SOLD_OUT', 'ENDED'],
  SOLD_OUT: ['SOLD_OUT', 'PUBLISHED', 'ENDED'],
  ENDED: ['ENDED'],
};

const RECENT_ORDERS_LIMIT = 50;

export class EventError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'EventError';
  }
}

export interface ListPublicEventsQuery {
  q?: string;
  category?: EventCategory;
  from?: Date;
  to?: Date;
  sort: 'date' | 'price' | 'popular';
  status: 'active' | 'ended';
}

export interface PublicEventSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: EventCategory;
  venueName: string;
  city: string;
  bannerUrl: string;
  startAt: Date;
  endAt: Date;
  venuePreset: VenuePresetKey;
  isDemoProtected: boolean;
  status: EventStatus;
  minPriceIdr: number;
  totalCapacity: number;
  availableCapacity: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface TierWithAvailability {
  id: string;
  eventId: string;
  name: string;
  zoneKey: string;
  type: 'QUOTA' | 'SEATED';
  priceIdr: number;
  totalQuota: number;
  availableQuota: number;
  isActive: boolean;
  sortOrder: number;
}

export interface OrganizerTierBreakdown extends TierWithAvailability {
  soldCount: number;
  heldCount: number;
}

export interface PublicSeatView {
  id: string;
  tierId: string;
  section: string;
  rowLabel: string;
  seatNumber: number;
  effectiveStatus: SeatStatus;
}

export interface OrganizerEventKpi extends PublicEventSummary {
  soldCount: number;
  capacity: number;
  confirmedGrossRevenueIdr: number;
  checkedInCount: number;
  latePaymentReviewCount: number;
}

interface SeatTierStats {
  totalSeats: number;
  soldSeats: number;
  heldSeats: number;
  availableSeats: number;
}

interface QuotaTierStats {
  soldQty: number;
  heldQty: number;
  expiredPendingQty: number;
}

interface EventStatsBundle {
  seatByTierId: Map<string, SeatTierStats>;
  quotaByTierId: Map<string, QuotaTierStats>;
  soldCountByEventId: Map<string, number>;
  revenueByEventId: Map<string, number>;
  lateReviewByEventId: Map<string, number>;
  checkedInByEventId: Map<string, number>;
}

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

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 170);
  return base.length >= 3 ? base : `event-${crypto.randomBytes(3).toString('hex')}`;
}

async function resolveEventSlug(
  executor: DbExecutor,
  title: string,
  explicitSlug?: string,
): Promise<string> {
  if (explicitSlug) {
    return explicitSlug;
  }
  const base = slugifyTitle(title);
  const [existing] = await executor
    .select({ id: events.id })
    .from(events)
    .where(eq(events.slug, base))
    .limit(1);
  if (!existing) {
    return base;
  }
  return `${base.slice(0, 172)}-${crypto.randomBytes(3).toString('hex')}`;
}

function validateTiersForPreset(venuePreset: VenuePresetKey, tiers: EventTierInput[]): void {
  const preset = VENUE_PRESETS[venuePreset];
  const zoneMap = new Map(preset.zones.map((zone) => [zone.zoneKey, zone]));
  const seenKeys = new Set<string>();
  let activeCount = 0;

  for (const tier of tiers) {
    if (seenKeys.has(tier.zoneKey)) {
      throw new EventError(400, `Duplicate zoneKey "${tier.zoneKey}"`);
    }
    seenKeys.add(tier.zoneKey);

    const zoneDef = zoneMap.get(tier.zoneKey);
    if (!zoneDef) {
      throw new EventError(
        400,
        `Invalid zoneKey "${tier.zoneKey}" for venuePreset "${venuePreset}"`,
      );
    }
    if (tier.type !== zoneDef.type) {
      throw new EventError(
        400,
        `Tier "${tier.zoneKey}" must have type "${zoneDef.type}" for venuePreset "${venuePreset}"`,
      );
    }
    if (tier.isActive) {
      activeCount += 1;
      if (tier.type === 'QUOTA' && (!tier.totalQuota || tier.totalQuota <= 0)) {
        throw new EventError(400, `Active QUOTA tier "${tier.zoneKey}" requires totalQuota > 0`);
      }
    }
  }

  if (activeCount === 0) {
    throw new EventError(400, 'At least one active tier is required');
  }
}

async function fetchStatsBundle(
  executor: DbExecutor,
  eventIds: string[],
): Promise<EventStatsBundle> {
  const seatByTierId = new Map<string, SeatTierStats>();
  const quotaByTierId = new Map<string, QuotaTierStats>();
  const soldCountByEventId = new Map<string, number>();
  const revenueByEventId = new Map<string, number>();
  const lateReviewByEventId = new Map<string, number>();
  const checkedInByEventId = new Map<string, number>();

  if (eventIds.length === 0) {
    return {
      seatByTierId,
      quotaByTierId,
      soldCountByEventId,
      revenueByEventId,
      lateReviewByEventId,
      checkedInByEventId,
    };
  }

  const seatRows = await executor
    .select({
      tierId: seats.tierId,
      totalSeats: sql<number>`count(*)::int`,
      soldSeats: sql<number>`count(*) filter (where ${seats.status} = 'SOLD')::int`,
      heldSeats: sql<number>`count(*) filter (where ${seats.status} = 'HELD' and ${seats.heldUntil} > now())::int`,
      availableSeats: sql<number>`count(*) filter (where ${seats.status} = 'AVAILABLE' or (${seats.status} = 'HELD' and (${seats.heldUntil} is null or ${seats.heldUntil} <= now())))::int`,
    })
    .from(seats)
    .where(inArray(seats.eventId, eventIds))
    .groupBy(seats.tierId);

  const quotaRows = await executor
    .select({
      tierId: orderItems.tierId,
      soldQty: sql<string>`coalesce(sum(${orderItems.quantity}) filter (where ${orders.status} = 'PAID'), 0)`,
      heldQty: sql<string>`coalesce(sum(${orderItems.quantity}) filter (where ${orders.status} = 'PENDING' and ${orders.expiresAt} > now()), 0)`,
      expiredPendingQty: sql<string>`coalesce(sum(${orderItems.quantity}) filter (where ${orders.status} = 'PENDING' and ${orders.expiresAt} <= now()), 0)`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(inArray(orders.eventId, eventIds), sql`${orderItems.seatId} is null`))
    .groupBy(orderItems.tierId);

  const orderItemSoldRows = await executor
    .select({
      eventId: orders.eventId,
      soldCount: sql<string>`coalesce(sum(${orderItems.quantity}) filter (where ${orders.status} = 'PAID'), 0)`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(inArray(orders.eventId, eventIds))
    .groupBy(orders.eventId);

  const orderKpiRows = await executor
    .select({
      eventId: orders.eventId,
      // Confirmed revenue counts strictly PAID orders; LATE_PAYMENT_REVIEW is tracked separately.
      confirmedGrossRevenueIdr: sql<string>`coalesce(sum(${orders.totalIdr}) filter (where ${orders.status} = 'PAID'), 0)`,
      latePaymentReviewCount: sql<number>`count(*) filter (where ${orders.status} = 'LATE_PAYMENT_REVIEW')::int`,
    })
    .from(orders)
    .where(inArray(orders.eventId, eventIds))
    .groupBy(orders.eventId);

  const checkInRows = await executor
    .select({
      eventId: tickets.eventId,
      checkedInCount: sql<number>`count(*) filter (where ${tickets.status} = 'CHECKED_IN')::int`,
    })
    .from(tickets)
    .where(inArray(tickets.eventId, eventIds))
    .groupBy(tickets.eventId);

  for (const row of seatRows) {
    seatByTierId.set(row.tierId, {
      totalSeats: Number(row.totalSeats),
      soldSeats: Number(row.soldSeats),
      heldSeats: Number(row.heldSeats),
      availableSeats: Number(row.availableSeats),
    });
  }
  for (const row of quotaRows) {
    quotaByTierId.set(row.tierId, {
      soldQty: Number(row.soldQty),
      heldQty: Number(row.heldQty),
      expiredPendingQty: Number(row.expiredPendingQty),
    });
  }
  for (const row of orderItemSoldRows) {
    soldCountByEventId.set(row.eventId, Number(row.soldCount));
  }
  for (const row of orderKpiRows) {
    revenueByEventId.set(row.eventId, Number(row.confirmedGrossRevenueIdr));
    lateReviewByEventId.set(row.eventId, Number(row.latePaymentReviewCount));
  }
  for (const row of checkInRows) {
    checkedInByEventId.set(row.eventId, Number(row.checkedInCount));
  }

  return {
    seatByTierId,
    quotaByTierId,
    soldCountByEventId,
    revenueByEventId,
    lateReviewByEventId,
    checkedInByEventId,
  };
}

function computeTierMetrics(tier: TierRow, stats: EventStatsBundle): {
  view: OrganizerTierBreakdown;
  committed: number;
} {
  if (tier.type === 'SEATED') {
    const seatStats = stats.seatByTierId.get(tier.id);
    const totalQuota = seatStats ? seatStats.totalSeats : tier.isActive ? tier.totalQuota : 0;
    const soldCount = seatStats ? seatStats.soldSeats : 0;
    const heldCount = seatStats ? seatStats.heldSeats : 0;
    const availableQuota = seatStats
      ? seatStats.availableSeats
      : tier.isActive
        ? tier.availableQuota
        : 0;

    return {
      view: {
        id: tier.id,
        eventId: tier.eventId,
        name: tier.name,
        zoneKey: tier.zoneKey,
        type: tier.type,
        priceIdr: tier.priceIdr,
        totalQuota,
        availableQuota,
        isActive: tier.isActive,
        sortOrder: tier.sortOrder,
        soldCount,
        heldCount,
      },
      committed: soldCount + heldCount,
    };
  }

  const quotaStats = stats.quotaByTierId.get(tier.id) ?? {
    soldQty: 0,
    heldQty: 0,
    expiredPendingQty: 0,
  };
  const effectiveAvailable = Math.min(
    tier.totalQuota,
    tier.availableQuota + quotaStats.expiredPendingQty,
  );
  // Fall back to quota column delta so direct quota updates without order rows still trigger the guard.
  const committedFromColumn = Math.max(0, tier.totalQuota - effectiveAvailable);
  const committed = Math.max(quotaStats.soldQty + quotaStats.heldQty, committedFromColumn);

  return {
    view: {
      id: tier.id,
      eventId: tier.eventId,
      name: tier.name,
      zoneKey: tier.zoneKey,
      type: tier.type,
      priceIdr: tier.priceIdr,
      totalQuota: tier.totalQuota,
      availableQuota: effectiveAvailable,
      isActive: tier.isActive,
      sortOrder: tier.sortOrder,
      soldCount: quotaStats.soldQty,
      heldCount: quotaStats.heldQty,
    },
    committed,
  };
}

function buildPublicSummary(
  event: EventRow,
  tiers: TierWithAvailability[],
): PublicEventSummary {
  const activeTiers = tiers.filter((tier) => tier.isActive);
  const minPriceIdr =
    activeTiers.length > 0 ? Math.min(...activeTiers.map((tier) => tier.priceIdr)) : 0;
  const totalCapacity = activeTiers.reduce((sum, tier) => sum + tier.totalQuota, 0);
  const availableCapacity = activeTiers.reduce((sum, tier) => sum + tier.availableQuota, 0);

  return {
    id: event.id,
    slug: event.slug,
    title: event.title,
    description: event.description,
    category: event.category,
    venueName: event.venueName,
    city: event.city,
    bannerUrl: event.bannerUrl,
    startAt: event.startAt,
    endAt: event.endAt,
    venuePreset: event.venuePreset,
    isDemoProtected: event.isDemoProtected,
    status: event.status,
    minPriceIdr,
    totalCapacity,
    availableCapacity,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

function toTierView(breakdown: OrganizerTierBreakdown): TierWithAvailability {
  return {
    id: breakdown.id,
    eventId: breakdown.eventId,
    name: breakdown.name,
    zoneKey: breakdown.zoneKey,
    type: breakdown.type,
    priceIdr: breakdown.priceIdr,
    totalQuota: breakdown.totalQuota,
    availableQuota: breakdown.availableQuota,
    isActive: breakdown.isActive,
    sortOrder: breakdown.sortOrder,
  };
}

async function insertSeatsForZones(
  executor: DbExecutor,
  eventId: string,
  venuePreset: VenuePresetKey,
  zoneKeys: string[],
  tierIdByZone: Map<string, string>,
): Promise<Map<string, number>> {
  const generated = generateSeatsFromPreset(venuePreset, zoneKeys);
  const counts = new Map<string, number>();
  if (generated.length === 0) {
    return counts;
  }

  const values = generated.map((seat) => {
    const tierId = tierIdByZone.get(seat.zoneKey);
    if (!tierId) {
      throw new EventError(400, `Missing tier for seated zone "${seat.zoneKey}"`);
    }
    counts.set(seat.zoneKey, (counts.get(seat.zoneKey) ?? 0) + 1);
    return {
      eventId,
      tierId,
      section: seat.section,
      rowLabel: seat.rowLabel,
      seatNumber: seat.seatNumber,
      status: 'AVAILABLE' as const,
    };
  });

  await executor.insert(seats).values(values);
  return counts;
}

async function hasTierReferences(executor: DbExecutor, tierIds: string[]): Promise<boolean> {
  if (tierIds.length === 0) {
    return false;
  }
  const orderItemRef = await executor
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(inArray(orderItems.tierId, tierIds))
    .limit(1);
  if (orderItemRef.length > 0) {
    return true;
  }
  const ticketRef = await executor
    .select({ id: tickets.id })
    .from(tickets)
    .where(inArray(tickets.tierId, tierIds))
    .limit(1);
  return ticketRef.length > 0;
}

export async function listPublicEvents(
  db: Database,
  query: ListPublicEventsQuery,
): Promise<PublicEventSummary[]> {
  const conditions = [
    query.status === 'ended'
      ? eq(events.status, 'ENDED')
      : inArray(events.status, ['PUBLISHED', 'SOLD_OUT']),
  ];

  if (query.category) {
    conditions.push(eq(events.category, query.category));
  }
  if (query.from) {
    conditions.push(gte(events.startAt, query.from));
  }
  if (query.to) {
    conditions.push(lte(events.startAt, query.to));
  }
  if (query.q && query.q.trim().length > 0) {
    const pattern = `%${escapeLikePattern(query.q.trim())}%`;
    const searchClause = or(
      ilike(events.title, pattern),
      ilike(events.description, pattern),
      ilike(events.venueName, pattern),
      ilike(events.city, pattern),
    );
    if (searchClause) {
      conditions.push(searchClause);
    }
  }

  const eventRows = await db
    .select()
    .from(events)
    .where(and(...conditions))
    .orderBy(query.status === 'ended' ? desc(events.startAt) : asc(events.startAt));

  if (eventRows.length === 0) {
    return [];
  }

  const eventIds = eventRows.map((row) => row.id);
  const tierRows = await db
    .select()
    .from(ticketTiers)
    .where(inArray(ticketTiers.eventId, eventIds))
    .orderBy(asc(ticketTiers.sortOrder), asc(ticketTiers.name));
  const stats = await fetchStatsBundle(db, eventIds);

  const tiersByEventId = new Map<string, TierWithAvailability[]>();
  for (const tier of tierRows) {
    const list = tiersByEventId.get(tier.eventId) ?? [];
    list.push(toTierView(computeTierMetrics(tier, stats).view));
    tiersByEventId.set(tier.eventId, list);
  }

  const items = eventRows.map((event) =>
    buildPublicSummary(event, tiersByEventId.get(event.id) ?? []),
  );

  if (query.sort === 'price') {
    items.sort(
      (a, b) => a.minPriceIdr - b.minPriceIdr || a.startAt.getTime() - b.startAt.getTime(),
    );
  } else if (query.sort === 'popular') {
    items.sort((a, b) => {
      const soldDiff =
        (stats.soldCountByEventId.get(b.id) ?? 0) - (stats.soldCountByEventId.get(a.id) ?? 0);
      return soldDiff !== 0 ? soldDiff : a.startAt.getTime() - b.startAt.getTime();
    });
  }

  return items;
}

async function loadPublicEventDetail(
  db: Database,
  event: EventRow,
): Promise<{
  event: PublicEventSummary;
  tiers: TierWithAvailability[];
  seats: PublicSeatView[];
  serverTime: string;
}> {
  const tierRows = await db
    .select()
    .from(ticketTiers)
    .where(eq(ticketTiers.eventId, event.id))
    .orderBy(asc(ticketTiers.sortOrder), asc(ticketTiers.name));
  const seatRows = await db
    .select({
      id: seats.id,
      tierId: seats.tierId,
      section: seats.section,
      rowLabel: seats.rowLabel,
      seatNumber: seats.seatNumber,
      effectiveStatus: sql<SeatStatus>`case when ${seats.status} = 'HELD' and (${seats.heldUntil} is null or ${seats.heldUntil} <= now()) then 'AVAILABLE'::seat_status else ${seats.status} end`,
    })
    .from(seats)
    .where(eq(seats.eventId, event.id))
    .orderBy(asc(seats.section), asc(seats.rowLabel), asc(seats.seatNumber));
  const stats = await fetchStatsBundle(db, [event.id]);

  const tiers = tierRows.map((tier) => toTierView(computeTierMetrics(tier, stats).view));

  return {
    event: buildPublicSummary(event, tiers),
    tiers,
    seats: seatRows,
    serverTime: new Date().toISOString(),
  };
}

export async function getPublicEventBySlug(
  db: Database,
  slug: string,
  viewerRole: 'BUYER' | 'ORGANIZER' | null,
): Promise<{
  event: PublicEventSummary;
  tiers: TierWithAvailability[];
  seats: PublicSeatView[];
  serverTime: string;
}> {
  const [event] = await db
    .select()
    .from(events)
    .where(eq(events.slug, slug))
    .limit(1);

  if (!event || (event.status === 'DRAFT' && viewerRole !== 'ORGANIZER')) {
    throw new EventError(404, 'Event not found');
  }

  return loadPublicEventDetail(db, event);
}

export async function getEventSnapshotById(
  db: Database,
  eventId: string,
  viewerRole: 'BUYER' | 'ORGANIZER' | null,
): Promise<{
  eventId: string;
  seats: PublicSeatView[];
  tiers: TierWithAvailability[];
  serverTime: string;
}> {
  const [event] = await db
    .select()
    .from(events)
    .where(eq(events.id, eventId))
    .limit(1);

  if (!event || (event.status === 'DRAFT' && viewerRole !== 'ORGANIZER')) {
    throw new EventError(404, 'Event not found');
  }

  const detail = await loadPublicEventDetail(db, event);
  return {
    eventId: detail.event.id,
    seats: detail.seats,
    tiers: detail.tiers,
    serverTime: detail.serverTime,
  };
}

export async function listOrganizerEvents(db: Database): Promise<OrganizerEventKpi[]> {
  const eventRows = await db
    .select()
    .from(events)
    .orderBy(desc(events.createdAt), asc(events.startAt));

  if (eventRows.length === 0) {
    return [];
  }

  const eventIds = eventRows.map((row) => row.id);
  const tierRows = await db
    .select()
    .from(ticketTiers)
    .where(inArray(ticketTiers.eventId, eventIds))
    .orderBy(asc(ticketTiers.sortOrder), asc(ticketTiers.name));
  const stats = await fetchStatsBundle(db, eventIds);

  const tiersByEventId = new Map<string, TierWithAvailability[]>();
  for (const tier of tierRows) {
    const list = tiersByEventId.get(tier.eventId) ?? [];
    list.push(toTierView(computeTierMetrics(tier, stats).view));
    tiersByEventId.set(tier.eventId, list);
  }

  return eventRows.map((event) => {
    const summary = buildPublicSummary(event, tiersByEventId.get(event.id) ?? []);
    return {
      ...summary,
      soldCount: stats.soldCountByEventId.get(event.id) ?? 0,
      capacity: summary.totalCapacity,
      confirmedGrossRevenueIdr: stats.revenueByEventId.get(event.id) ?? 0,
      checkedInCount: stats.checkedInByEventId.get(event.id) ?? 0,
      latePaymentReviewCount: stats.lateReviewByEventId.get(event.id) ?? 0,
    };
  });
}

export async function getOrganizerEventDetail(db: Database, eventId: string) {
  const [event] = await db
    .select()
    .from(events)
    .where(eq(events.id, eventId))
    .limit(1);

  if (!event) {
    throw new EventError(404, 'Event not found');
  }

  const tierRows = await db
    .select()
    .from(ticketTiers)
    .where(eq(ticketTiers.eventId, event.id))
    .orderBy(asc(ticketTiers.sortOrder), asc(ticketTiers.name));
  const stats = await fetchStatsBundle(db, [event.id]);
  const recentOrders = await db
    .select({
      id: orders.id,
      orderCode: orders.orderCode,
      userId: orders.userId,
      contactName: orders.contactName,
      contactEmail: orders.contactEmail,
      subtotalIdr: orders.subtotalIdr,
      serviceFeeIdr: orders.serviceFeeIdr,
      totalIdr: orders.totalIdr,
      status: orders.status,
      paymentProvider: orders.paymentProvider,
      paymentRef: orders.paymentRef,
      expiresAt: orders.expiresAt,
      paidAt: orders.paidAt,
      resolutionNote: orders.resolutionNote,
      resolvedAt: orders.resolvedAt,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .where(eq(orders.eventId, event.id))
    .orderBy(
      sql`case when ${orders.status} = 'LATE_PAYMENT_REVIEW' then 0 else 1 end`,
      desc(orders.createdAt),
    )
    .limit(RECENT_ORDERS_LIMIT);
  const attendeeTickets = await db
    .select({
      id: tickets.id,
      orderId: tickets.orderId,
      tierId: tickets.tierId,
      tierName: ticketTiers.name,
      seatId: tickets.seatId,
      section: seats.section,
      rowLabel: seats.rowLabel,
      seatNumber: seats.seatNumber,
      ownerName: tickets.ownerName,
      ownerEmail: tickets.ownerEmail,
      ticketCode: tickets.ticketCode,
      status: tickets.status,
      checkedInAt: tickets.checkedInAt,
      checkedInBy: tickets.checkedInBy,
      cancelledAt: tickets.cancelledAt,
    })
    .from(tickets)
    .innerJoin(ticketTiers, eq(ticketTiers.id, tickets.tierId))
    .leftJoin(seats, eq(seats.id, tickets.seatId))
    .where(eq(tickets.eventId, event.id))
    .orderBy(asc(tickets.ticketCode));

  const tiers = tierRows.map((tier) => computeTierMetrics(tier, stats).view);
  const summary = buildPublicSummary(event, tiers);

  return {
    event: {
      ...summary,
      soldCount: stats.soldCountByEventId.get(event.id) ?? 0,
      capacity: summary.totalCapacity,
      confirmedGrossRevenueIdr: stats.revenueByEventId.get(event.id) ?? 0,
      checkedInCount: stats.checkedInByEventId.get(event.id) ?? 0,
      latePaymentReviewCount: stats.lateReviewByEventId.get(event.id) ?? 0,
    },
    tiers,
    orders: recentOrders,
    tickets: attendeeTickets,
  };
}

export async function createOrganizerEvent(
  db: Database,
  organizerId: string,
  input: CreateEventInput,
) {
  validateTiersForPreset(input.venuePreset, input.tiers);

  try {
    return await db.transaction(async (tx) => {
      const slug = await resolveEventSlug(tx, input.title, input.slug);

      const [createdEvent] = await tx
        .insert(events)
        .values({
          organizerId,
          slug,
          title: input.title,
          description: input.description,
          category: input.category,
          venueName: input.venueName,
          city: input.city,
          bannerUrl: input.bannerUrl,
          startAt: new Date(input.startAt),
          endAt: new Date(input.endAt),
          venuePreset: input.venuePreset,
          isDemoProtected: false,
          status: input.status,
        })
        .returning();

      if (!createdEvent) {
        throw new Error('Failed to create event');
      }

      const activeSeatedZoneKeys = input.tiers
        .filter((tier) => tier.isActive && tier.type === 'SEATED')
        .map((tier) => tier.zoneKey);
      const previewSeats = generateSeatsFromPreset(input.venuePreset, activeSeatedZoneKeys);
      const seatCountsByZone = new Map<string, number>();
      for (const seat of previewSeats) {
        seatCountsByZone.set(seat.zoneKey, (seatCountsByZone.get(seat.zoneKey) ?? 0) + 1);
      }

      const createdTiers = await tx
        .insert(ticketTiers)
        .values(
          input.tiers.map((tier) => {
            const totalQuota =
              tier.type === 'SEATED'
                ? tier.isActive
                  ? (seatCountsByZone.get(tier.zoneKey) ?? 0)
                  : 0
                : tier.isActive
                  ? tier.totalQuota!
                  : (tier.totalQuota ?? 0);
            return {
              eventId: createdEvent.id,
              name: tier.name,
              zoneKey: tier.zoneKey,
              type: tier.type,
              priceIdr: tier.priceIdr,
              totalQuota,
              availableQuota: totalQuota,
              isActive: tier.isActive,
              sortOrder: tier.sortOrder,
            };
          }),
        )
        .returning();

      const tierIdByZone = new Map(createdTiers.map((row) => [row.zoneKey, row.id]));
      if (activeSeatedZoneKeys.length > 0) {
        await insertSeatsForZones(
          tx,
          createdEvent.id,
          input.venuePreset,
          activeSeatedZoneKeys,
          tierIdByZone,
        );
      }

      const sortedTiers = [...createdTiers].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
      );
      return {
        event: buildPublicSummary(createdEvent, sortedTiers),
        tiers: sortedTiers,
        seatCount: previewSeats.length,
      };
    });
  } catch (error) {
    if (extractPgErrorCode(error) === '23505') {
      throw new EventError(409, 'Event slug is already in use');
    }
    throw error;
  }
}

export async function updateOrganizerEvent(
  db: Database,
  eventId: string,
  input: UpdateEventInput,
) {
  try {
    return await db.transaction(async (tx) => {
      // Lock the event row so concurrent sales or edits serialize around the post-sale guard.
      const [existingEvent] = await tx
        .select()
        .from(events)
        .where(eq(events.id, eventId))
        .for('update')
        .limit(1);

      if (!existingEvent) {
        throw new EventError(404, 'Event not found');
      }

      const nextStartAt = input.startAt ? new Date(input.startAt) : existingEvent.startAt;
      const nextEndAt = input.endAt ? new Date(input.endAt) : existingEvent.endAt;
      if (nextEndAt.getTime() <= nextStartAt.getTime()) {
        throw new EventError(400, 'endAt must be after startAt');
      }

      const nextStatus = input.status ?? existingEvent.status;
      if (!ALLOWED_STATUS_TRANSITIONS[existingEvent.status].includes(nextStatus)) {
        throw new EventError(
          409,
          `Cannot transition event status from ${existingEvent.status} to ${nextStatus}`,
        );
      }

      const existingTiers = await tx
        .select()
        .from(ticketTiers)
        .where(eq(ticketTiers.eventId, existingEvent.id))
        .orderBy(asc(ticketTiers.id))
        .for('update');
      const stats = await fetchStatsBundle(tx, [existingEvent.id]);

      const metricsByTierId = new Map(
        existingTiers.map((tier) => [tier.id, computeTierMetrics(tier, stats)]),
      );
      const totalCommitted = Array.from(metricsByTierId.values()).reduce(
        (sum, item) => sum + item.committed,
        0,
      );

      const targetPreset = input.venuePreset ?? existingEvent.venuePreset;
      const presetChanged = targetPreset !== existingEvent.venuePreset;

      if (presetChanged) {
        if (totalCommitted > 0) {
          throw new EventError(
            409,
            'Cannot change venuePreset after tickets have been sold or held',
          );
        }
        if (
          await hasTierReferences(
            tx,
            existingTiers.map((tier) => tier.id),
          )
        ) {
          throw new EventError(
            409,
            'Cannot change venuePreset while existing orders reference current tiers',
          );
        }
        if (!input.tiers) {
          throw new EventError(400, 'tiers must be provided when changing venuePreset');
        }
        validateTiersForPreset(targetPreset, input.tiers);

        await tx.delete(ticketTiers).where(eq(ticketTiers.eventId, existingEvent.id));

        const activeSeatedZones = input.tiers
          .filter((tier) => tier.isActive && tier.type === 'SEATED')
          .map((tier) => tier.zoneKey);
        const previewSeats = generateSeatsFromPreset(targetPreset, activeSeatedZones);
        const seatCountsByZone = new Map<string, number>();
        for (const seat of previewSeats) {
          seatCountsByZone.set(seat.zoneKey, (seatCountsByZone.get(seat.zoneKey) ?? 0) + 1);
        }

        const recreatedTiers = await tx
          .insert(ticketTiers)
          .values(
            input.tiers.map((tier) => {
              const totalQuota =
                tier.type === 'SEATED'
                  ? tier.isActive
                    ? (seatCountsByZone.get(tier.zoneKey) ?? 0)
                    : 0
                  : tier.isActive
                    ? tier.totalQuota!
                    : (tier.totalQuota ?? 0);
              return {
                eventId: existingEvent.id,
                name: tier.name,
                zoneKey: tier.zoneKey,
                type: tier.type,
                priceIdr: tier.priceIdr,
                totalQuota,
                availableQuota: totalQuota,
                isActive: tier.isActive,
                sortOrder: tier.sortOrder,
              };
            }),
          )
          .returning();

        const tierIdByZone = new Map(recreatedTiers.map((row) => [row.zoneKey, row.id]));
        if (activeSeatedZones.length > 0) {
          await insertSeatsForZones(
            tx,
            existingEvent.id,
            targetPreset,
            activeSeatedZones,
            tierIdByZone,
          );
        }
      } else if (input.tiers) {
        validateTiersForPreset(targetPreset, input.tiers);

        const existingByZone = new Map(existingTiers.map((tier) => [tier.zoneKey, tier]));
        const incomingZoneKeys = new Set(input.tiers.map((tier) => tier.zoneKey));

        for (const existingTier of existingTiers) {
          if (!incomingZoneKeys.has(existingTier.zoneKey)) {
            const committed = metricsByTierId.get(existingTier.id)?.committed ?? 0;
            if (committed > 0) {
              throw new EventError(
                409,
                `Cannot delete tier "${existingTier.name}" with sold or held tickets`,
              );
            }
            if (await hasTierReferences(tx, [existingTier.id])) {
              throw new EventError(
                409,
                `Cannot delete tier "${existingTier.name}" referenced by existing orders`,
              );
            }
            await tx.delete(ticketTiers).where(eq(ticketTiers.id, existingTier.id));
          }
        }

        for (const incoming of input.tiers) {
          const existingTier = existingByZone.get(incoming.zoneKey);
          if (!existingTier) {
            const activeSeated = incoming.type === 'SEATED' && incoming.isActive;
            const seatPreview = activeSeated
              ? generateSeatsFromPreset(targetPreset, [incoming.zoneKey])
              : [];
            const totalQuota =
              incoming.type === 'SEATED'
                ? seatPreview.length
                : incoming.isActive
                  ? incoming.totalQuota!
                  : (incoming.totalQuota ?? 0);

            const [insertedTier] = await tx
              .insert(ticketTiers)
              .values({
                eventId: existingEvent.id,
                name: incoming.name,
                zoneKey: incoming.zoneKey,
                type: incoming.type,
                priceIdr: incoming.priceIdr,
                totalQuota,
                availableQuota: totalQuota,
                isActive: incoming.isActive,
                sortOrder: incoming.sortOrder,
              })
              .returning();

            if (activeSeated && insertedTier) {
              await insertSeatsForZones(
                tx,
                existingEvent.id,
                targetPreset,
                [incoming.zoneKey],
                new Map([[incoming.zoneKey, insertedTier.id]]),
              );
            }
            continue;
          }

          const committed = metricsByTierId.get(existingTier.id)?.committed ?? 0;
          if (!incoming.isActive && existingTier.isActive && committed > 0) {
            throw new EventError(
              409,
              `Cannot deactivate tier "${existingTier.name}" with sold or held tickets`,
            );
          }

          if (existingTier.type === 'QUOTA') {
            const nextTotalQuota = incoming.isActive
              ? incoming.totalQuota!
              : (incoming.totalQuota ?? existingTier.totalQuota);

            if (nextTotalQuota < committed) {
              throw new EventError(
                409,
                `Cannot lower quota for "${existingTier.name}" below sold and held count (${committed})`,
              );
            }
            const delta = nextTotalQuota - existingTier.totalQuota;
            const nextAvailableQuota = existingTier.availableQuota + delta;
            if (nextAvailableQuota < 0) {
              throw new EventError(
                409,
                `Cannot lower quota for "${existingTier.name}" while expired holds are awaiting release`,
              );
            }

            await tx
              .update(ticketTiers)
              .set({
                name: incoming.name,
                priceIdr: incoming.priceIdr,
                totalQuota: nextTotalQuota,
                availableQuota: sql`${ticketTiers.availableQuota} + ${delta}`,
                isActive: incoming.isActive,
                sortOrder: incoming.sortOrder,
              })
              .where(eq(ticketTiers.id, existingTier.id));
          } else {
            const currentSeatStats = stats.seatByTierId.get(existingTier.id);
            const currentSeatCount = currentSeatStats?.totalSeats ?? 0;

            if (!incoming.isActive && existingTier.isActive) {
              if (await hasTierReferences(tx, [existingTier.id])) {
                throw new EventError(
                  409,
                  `Cannot deactivate seated tier "${existingTier.name}" referenced by existing orders`,
                );
              }
              await tx.delete(seats).where(eq(seats.tierId, existingTier.id));
              await tx
                .update(ticketTiers)
                .set({
                  name: incoming.name,
                  priceIdr: incoming.priceIdr,
                  totalQuota: 0,
                  availableQuota: 0,
                  isActive: false,
                  sortOrder: incoming.sortOrder,
                })
                .where(eq(ticketTiers.id, existingTier.id));
            } else if (incoming.isActive && currentSeatCount === 0) {
              const generated = generateSeatsFromPreset(targetPreset, [incoming.zoneKey]);
              await tx
                .update(ticketTiers)
                .set({
                  name: incoming.name,
                  priceIdr: incoming.priceIdr,
                  totalQuota: generated.length,
                  availableQuota: generated.length,
                  isActive: true,
                  sortOrder: incoming.sortOrder,
                })
                .where(eq(ticketTiers.id, existingTier.id));
              await insertSeatsForZones(
                tx,
                existingEvent.id,
                targetPreset,
                [incoming.zoneKey],
                new Map([[incoming.zoneKey, existingTier.id]]),
              );
            } else {
              await tx
                .update(ticketTiers)
                .set({
                  name: incoming.name,
                  priceIdr: incoming.priceIdr,
                  isActive: incoming.isActive,
                  sortOrder: incoming.sortOrder,
                })
                .where(eq(ticketTiers.id, existingTier.id));
            }
          }
        }
      }

      const [updatedEvent] = await tx
        .update(events)
        .set({
          title: input.title ?? existingEvent.title,
          slug: input.slug ?? existingEvent.slug,
          description: input.description ?? existingEvent.description,
          category: input.category ?? existingEvent.category,
          venueName: input.venueName ?? existingEvent.venueName,
          city: input.city ?? existingEvent.city,
          bannerUrl: input.bannerUrl ?? existingEvent.bannerUrl,
          startAt: nextStartAt,
          endAt: nextEndAt,
          venuePreset: targetPreset,
          status: nextStatus,
          updatedAt: new Date(),
        })
        .where(eq(events.id, existingEvent.id))
        .returning();

      if (!updatedEvent) {
        throw new Error('Failed to update event');
      }

      const finalTiers = await tx
        .select()
        .from(ticketTiers)
        .where(eq(ticketTiers.eventId, existingEvent.id))
        .orderBy(asc(ticketTiers.sortOrder), asc(ticketTiers.name));
      const finalStats = await fetchStatsBundle(tx, [existingEvent.id]);

      const tierViews = finalTiers.map((tier) => computeTierMetrics(tier, finalStats).view);
      return {
        event: buildPublicSummary(updatedEvent, tierViews),
        tiers: tierViews,
      };
    });
  } catch (error) {
    if (extractPgErrorCode(error) === '23505') {
      throw new EventError(409, 'Event slug is already in use');
    }
    throw error;
  }
}

export async function deleteOrganizerEvent(db: Database, eventId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [existingEvent] = await tx
      .select()
      .from(events)
      .where(eq(events.id, eventId))
      .for('update')
      .limit(1);

    if (!existingEvent) {
      throw new EventError(404, 'Event not found');
    }
    if (existingEvent.isDemoProtected) {
      throw new EventError(403, 'Protected demo events cannot be deleted');
    }

    const existingTiers = await tx
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.eventId, existingEvent.id));
    const stats = await fetchStatsBundle(tx, [existingEvent.id]);

    const totalCommitted = existingTiers.reduce(
      (sum, tier) => sum + computeTierMetrics(tier, stats).committed,
      0,
    );
    if (totalCommitted > 0) {
      throw new EventError(409, 'Cannot delete event with sold or held tickets');
    }

    const orderRef = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.eventId, existingEvent.id))
      .limit(1);
    if (orderRef.length > 0) {
      throw new EventError(409, 'Cannot delete event with existing order history');
    }
    const ticketRef = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(eq(tickets.eventId, existingEvent.id))
      .limit(1);
    if (ticketRef.length > 0) {
      throw new EventError(409, 'Cannot delete event with existing order history');
    }

    await tx.delete(events).where(eq(events.id, existingEvent.id));
  });
}
