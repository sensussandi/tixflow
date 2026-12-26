import crypto from 'node:crypto';
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  HOLD_DURATION_SECONDS,
  SERVICE_FEE_RATE,
  type OrderStatus,
  type ReserveOrderInput,
} from '@tixflow/shared';
import type { Database } from '../../db/index.js';
import { events, orderItems, orders, seats, ticketTiers } from '../../db/schema.js';
import type { AuthUser } from '../../plugins/auth.js';
import { expireOrderInTx, releasePendingOrderInTx } from './expiry-worker.js';
import {
  OrderError,
  compareIds,
  extractPgError,
  getDbNow,
  notifySeatUpdate,
  type OnSeatUpdate,
  type SeatUpdatePayload,
  type TierUpdateItem,
} from './types.js';

const RESERVE_RATE_LIMIT_MAX = 20;
const RESERVE_RATE_LIMIT_WINDOW_SECONDS = 60;
const MAX_RESERVE_ATTEMPTS = 4;

const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return { current, ttl }
`;

class RetryLazyExpiryError extends Error {
  constructor(public readonly orderIds: string[]) {
    super('Expired holds must be released before reserving');
    this.name = 'RetryLazyExpiryError';
  }
}

export interface ReserveOrderResult {
  orderId: string;
  orderCode: string;
  expiresAt: string;
  serverTime: string;
  subtotalIdr: number;
  serviceFeeIdr: number;
  totalIdr: number;
}

export interface OrderDetailItem {
  id: string;
  tierId: string;
  tierName: string;
  tierType: 'QUOTA' | 'SEATED';
  seatId: string | null;
  seatLabel: string | null;
  section: string | null;
  rowLabel: string | null;
  seatNumber: number | null;
  quantity: number;
  unitPriceIdr: number;
}

export interface OrderDetailResult {
  id: string;
  orderCode: string;
  eventId: string;
  event: {
    id: string;
    slug: string;
    title: string;
    venueName: string;
    city: string;
    startAt: string;
    endAt: string;
    bannerUrl: string;
  } | null;
  status: OrderStatus;
  subtotalIdr: number;
  serviceFeeIdr: number;
  totalIdr: number;
  expiresAt: string;
  serverTime: string;
  contactName: string;
  contactEmail: string;
  paymentProvider: 'simulator' | 'midtrans' | null;
  paymentRef: string | null;
  paymentUrl: string | null;
  paidAt: string | null;
  createdAt: string;
  items: OrderDetailItem[];
}

export interface ActivePendingOrderResult {
  order: {
    id: string;
    orderCode: string;
    eventId: string;
    status: OrderStatus;
    subtotalIdr: number;
    serviceFeeIdr: number;
    totalIdr: number;
    expiresAt: string;
    paymentProvider: 'simulator' | 'midtrans' | null;
    paymentRef: string | null;
    paymentUrl: string | null;
    createdAt: string;
  } | null;
  serverTime: string;
}

function generateOrderCode(): string {
  return `TF-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

async function enforceReserveRateLimit(redis: Redis, userId: string): Promise<void> {
  const key = `rl:orders:reserve:${userId}`;
  let result: [number | string, number | string];
  try {
    result = (await redis.eval(
      RATE_LIMIT_LUA,
      1,
      key,
      RESERVE_RATE_LIMIT_WINDOW_SECONDS,
    )) as [number | string, number | string];
  } catch {
    return;
  }

  const count = Number(result[0]);
  const ttl = Number(result[1]);
  if (count > RESERVE_RATE_LIMIT_MAX) {
    const retryAfterSeconds = ttl > 0 ? ttl : RESERVE_RATE_LIMIT_WINDOW_SECONDS;
    throw new OrderError(
      429,
      'RATE_LIMITED',
      'Too many reservation attempts. Please try again later.',
      { retryAfterSeconds },
    );
  }
}

async function expireOrdersOutsideTx(
  db: Database,
  orderIds: string[],
  attempted: Set<string>,
  onSeatUpdate?: OnSeatUpdate,
): Promise<boolean> {
  const uniqueIds = Array.from(new Set(orderIds))
    .filter((id) => !attempted.has(id))
    .sort(compareIds);

  if (uniqueIds.length === 0) {
    return false;
  }

  let releasedAny = false;
  for (const orderId of uniqueIds) {
    attempted.add(orderId);
    const payload = await db.transaction((tx) => expireOrderInTx(tx, orderId));
    if (payload) {
      releasedAny = true;
      if (payload.seats.length > 0 || payload.tiers.length > 0) {
        await notifySeatUpdate(onSeatUpdate, payload);
      }
    }
  }
  return releasedAny;
}

async function delayDeadlockRetry(): Promise<void> {
  const ms = 10 + Math.floor(Math.random() * 25);
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function formatSeatLabel(rowLabel: string | null, seatNumber: number | null): string | null {
  if (!rowLabel || seatNumber === null) {
    return null;
  }
  return `${rowLabel}-${String(seatNumber).padStart(2, '0')}`;
}

export async function reserveOrder(
  db: Database,
  redis: Redis,
  user: AuthUser,
  input: ReserveOrderInput,
  onSeatUpdate?: OnSeatUpdate,
): Promise<ReserveOrderResult> {
  await enforceReserveRateLimit(redis, user.id);

  const [event] = await db
    .select({ id: events.id, status: events.status })
    .from(events)
    .where(eq(events.id, input.eventId))
    .limit(1);

  if (!event) {
    throw new OrderError(404, 'EVENT_NOT_FOUND', 'Event not found');
  }
  if (event.status !== 'PUBLISHED') {
    throw new OrderError(409, 'EVENT_NOT_AVAILABLE', 'Event is not open for reservations');
  }

  const sortedSeatIds = [...input.seatIds].sort(compareIds);
  const sortedQuotaItems = [...input.quotaItems].sort((a, b) => compareIds(a.tierId, b.tierId));
  const attemptedLazyExpireIds = new Set<string>();

  // Pre-expire user's stale PENDING order and stale holds outside the main lock scope
  // so every transaction respects the global orders -> seats ASC -> ticket_tiers ASC order.
  const [userPending] = await db
    .select({
      id: orders.id,
      isExpired: sql<boolean>`${orders.expiresAt} <= now()`,
    })
    .from(orders)
    .where(
      and(
        eq(orders.userId, user.id),
        eq(orders.eventId, input.eventId),
        eq(orders.status, 'PENDING'),
      ),
    )
    .limit(1);

  if (userPending) {
    if (!userPending.isExpired) {
      throw new OrderError(
        409,
        'ACTIVE_PENDING_ORDER',
        'You already have an active pending order for this event',
        { activeOrderId: userPending.id },
      );
    }
    await expireOrdersOutsideTx(db, [userPending.id], attemptedLazyExpireIds, onSeatUpdate);
  }

  if (sortedSeatIds.length > 0) {
    const staleSeats = await db
      .select({ heldByOrderId: seats.heldByOrderId })
      .from(seats)
      .where(
        and(
          eq(seats.eventId, input.eventId),
          inArray(seats.id, sortedSeatIds),
          eq(seats.status, 'HELD'),
          lte(seats.heldUntil, sql`now()`),
        ),
      );
    const staleOrderIds = staleSeats
      .map((s) => s.heldByOrderId)
      .filter((id): id is string => id !== null);
    await expireOrdersOutsideTx(db, staleOrderIds, attemptedLazyExpireIds, onSeatUpdate);
  }

  for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt += 1) {
    try {
      const committed = await db.transaction(async (tx) => {
        const serverNow = await getDbNow(tx);
        const expiresAt = new Date(serverNow.getTime() + HOLD_DURATION_SECONDS * 1000);

        const [currentEvent] = await tx
          .select({ status: events.status })
          .from(events)
          .where(eq(events.id, input.eventId))
          .limit(1);

        if (!currentEvent) {
          throw new OrderError(404, 'EVENT_NOT_FOUND', 'Event not found');
        }
        if (currentEvent.status !== 'PUBLISHED') {
          throw new OrderError(409, 'EVENT_NOT_AVAILABLE', 'Event is not open for reservations');
        }

        const unavailableSeatIds: string[] = [];
        const seatExpiredOrderIds: string[] = [];
        const orphanSeatedTierIds = new Set<string>();
        const seatCountByTierId = new Map<string, number>();
        let lockedSeats: Array<{
          id: string;
          eventId: string;
          tierId: string;
          status: 'AVAILABLE' | 'HELD' | 'SOLD';
          heldByOrderId: string | null;
          heldUntil: Date | null;
        }> = [];

        if (sortedSeatIds.length > 0) {
          lockedSeats = await tx
            .select({
              id: seats.id,
              eventId: seats.eventId,
              tierId: seats.tierId,
              status: seats.status,
              heldByOrderId: seats.heldByOrderId,
              heldUntil: seats.heldUntil,
            })
            .from(seats)
            .where(inArray(seats.id, sortedSeatIds))
            .orderBy(asc(seats.id))
            .for('update');

          const foundIds = new Set(lockedSeats.map((s) => s.id));
          for (const seatId of sortedSeatIds) {
            if (!foundIds.has(seatId)) {
              throw new OrderError(400, 'INVALID_SEAT', `Seat "${seatId}" does not exist`);
            }
          }

          for (const seat of lockedSeats) {
            if (seat.eventId !== input.eventId) {
              throw new OrderError(
                400,
                'INVALID_EVENT_ITEM',
                'All seats must belong to the requested event',
              );
            }

            if (seat.status === 'SOLD') {
              unavailableSeatIds.push(seat.id);
            } else if (seat.status === 'HELD') {
              const isExpired =
                seat.heldUntil === null || seat.heldUntil.getTime() <= serverNow.getTime();
              if (!isExpired) {
                unavailableSeatIds.push(seat.id);
              } else if (seat.heldByOrderId && !attemptedLazyExpireIds.has(seat.heldByOrderId)) {
                seatExpiredOrderIds.push(seat.heldByOrderId);
              } else if (seat.heldByOrderId) {
                unavailableSeatIds.push(seat.id);
              } else {
                // Orphaned HELD row with no backing order; sync tier quota from live seat counts.
                orphanSeatedTierIds.add(seat.tierId);
              }
            }

            seatCountByTierId.set(seat.tierId, (seatCountByTierId.get(seat.tierId) ?? 0) + 1);
          }
        }

        if (seatExpiredOrderIds.length > 0) {
          throw new RetryLazyExpiryError(seatExpiredOrderIds);
        }

        const allTierIds = Array.from(
          new Set([
            ...seatCountByTierId.keys(),
            ...sortedQuotaItems.map((item) => item.tierId),
          ]),
        ).sort(compareIds);

        const lockedTiers = await tx
          .select({
            id: ticketTiers.id,
            eventId: ticketTiers.eventId,
            type: ticketTiers.type,
            priceIdr: ticketTiers.priceIdr,
            availableQuota: ticketTiers.availableQuota,
            isActive: ticketTiers.isActive,
          })
          .from(ticketTiers)
          .where(inArray(ticketTiers.id, allTierIds))
          .orderBy(asc(ticketTiers.id))
          .for('update');

        const tierById = new Map(lockedTiers.map((tier) => [tier.id, tier]));
        for (const tierId of allTierIds) {
          const tier = tierById.get(tierId);
          if (!tier) {
            throw new OrderError(400, 'INVALID_TIER', `Tier "${tierId}" does not exist`);
          }
          if (tier.eventId !== input.eventId) {
            throw new OrderError(
              400,
              'INVALID_EVENT_ITEM',
              'All ticket tiers must belong to the requested event',
            );
          }
          if (!tier.isActive) {
            throw new OrderError(400, 'TIER_INACTIVE', 'Selected ticket tier is not active');
          }
        }

        for (const tierId of seatCountByTierId.keys()) {
          if (tierById.get(tierId)!.type !== 'SEATED') {
            throw new OrderError(400, 'INVALID_TIER_TYPE', 'Selected seat belongs to a non-seated tier');
          }
        }

        const unavailableTierIds: string[] = [];
        const shortQuotaTierIds: string[] = [];
        for (const item of sortedQuotaItems) {
          const tier = tierById.get(item.tierId)!;
          if (tier.type !== 'QUOTA') {
            throw new OrderError(
              400,
              'INVALID_TIER_TYPE',
              'Quota reservations only support QUOTA tiers',
            );
          }
          if (tier.availableQuota < item.quantity) {
            shortQuotaTierIds.push(item.tierId);
            unavailableTierIds.push(item.tierId);
          }
        }

        if (shortQuotaTierIds.length > 0) {
          const expiredQuotaOrders = await tx
            .selectDistinct({ id: orders.id })
            .from(orders)
            .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
            .where(
              and(
                eq(orders.eventId, input.eventId),
                eq(orders.status, 'PENDING'),
                lte(orders.expiresAt, serverNow),
                isNull(orderItems.seatId),
                inArray(orderItems.tierId, shortQuotaTierIds),
              ),
            )
            .orderBy(asc(orders.id))
            .limit(20);
          const unattempted = expiredQuotaOrders
            .map((o) => o.id)
            .filter((id) => !attemptedLazyExpireIds.has(id));
          if (unattempted.length > 0) {
            throw new RetryLazyExpiryError(unattempted);
          }
        }

        if (unavailableSeatIds.length > 0 || unavailableTierIds.length > 0) {
          const code =
            unavailableSeatIds.length > 0 && unavailableTierIds.length > 0
              ? 'INVENTORY_UNAVAILABLE'
              : unavailableSeatIds.length > 0
                ? 'SEATS_UNAVAILABLE'
                : 'QUOTA_INSUFFICIENT';
          throw new OrderError(
            409,
            code,
            'One or more selected seats or ticket quotas are no longer available',
            {
              unavailableSeatIds: unavailableSeatIds.length > 0 ? unavailableSeatIds : undefined,
              unavailableTierIds: unavailableTierIds.length > 0 ? unavailableTierIds : undefined,
            },
          );
        }

        let subtotalIdr = 0;
        for (const seat of lockedSeats) {
          subtotalIdr += tierById.get(seat.tierId)!.priceIdr;
        }
        for (const item of sortedQuotaItems) {
          subtotalIdr += tierById.get(item.tierId)!.priceIdr * item.quantity;
        }
        const serviceFeeIdr = Math.round(subtotalIdr * SERVICE_FEE_RATE);
        const totalIdr = subtotalIdr + serviceFeeIdr;
        const orderCode = generateOrderCode();

        const [createdOrder] = await tx
          .insert(orders)
          .values({
            orderCode,
            userId: user.id,
            eventId: input.eventId,
            contactName: user.name,
            contactEmail: user.email,
            subtotalIdr,
            serviceFeeIdr,
            totalIdr,
            status: 'PENDING',
            expiresAt,
          })
          .returning({
            id: orders.id,
            orderCode: orders.orderCode,
          });

        if (!createdOrder) {
          throw new Error('Failed to create order');
        }

        const itemsToInsert = [
          ...lockedSeats.map((seat) => ({
            orderId: createdOrder.id,
            tierId: seat.tierId,
            seatId: seat.id,
            quantity: 1,
            unitPriceIdr: tierById.get(seat.tierId)!.priceIdr,
          })),
          ...sortedQuotaItems.map((item) => ({
            orderId: createdOrder.id,
            tierId: item.tierId,
            seatId: null,
            quantity: item.quantity,
            unitPriceIdr: tierById.get(item.tierId)!.priceIdr,
          })),
        ];
        await tx.insert(orderItems).values(itemsToInsert);

        if (sortedSeatIds.length > 0) {
          await tx
            .update(seats)
            .set({
              status: 'HELD',
              heldByOrderId: createdOrder.id,
              heldUntil: expiresAt,
              version: sql`${seats.version} + 1`,
            })
            .where(inArray(seats.id, sortedSeatIds));
        }

        const quotaByTierId = new Map(sortedQuotaItems.map((item) => [item.tierId, item.quantity]));
        const updatedTiers: TierUpdateItem[] = [];

        for (const tierId of allTierIds) {
          const tier = tierById.get(tierId)!;
          if (tier.type === 'QUOTA') {
            const qty = quotaByTierId.get(tierId)!;
            const [updated] = await tx
              .update(ticketTiers)
              .set({ availableQuota: sql`${ticketTiers.availableQuota} - ${qty}` })
              .where(
                and(eq(ticketTiers.id, tierId), sql`${ticketTiers.availableQuota} >= ${qty}`),
              )
              .returning({ id: ticketTiers.id, availableQuota: ticketTiers.availableQuota });

            if (!updated) {
              throw new OrderError(
                409,
                'QUOTA_INSUFFICIENT',
                'Selected ticket quota is no longer available',
                { unavailableTierIds: [tierId] },
              );
            }
            updatedTiers.push(updated);
          } else {
            const seatQty = seatCountByTierId.get(tierId)!;
            const [updated] = orphanSeatedTierIds.has(tierId)
              ? await tx
                  .update(ticketTiers)
                  .set({
                    availableQuota: sql`(SELECT count(*)::int FROM ${seats} WHERE ${seats.tierId} = ${tierId} AND (${seats.status} = 'AVAILABLE' OR (${seats.status} = 'HELD' AND ${seats.heldByOrderId} IS NULL AND (${seats.heldUntil} IS NULL OR ${seats.heldUntil} <= ${serverNow.toISOString()}::timestamptz))))`,
                  })
                  .where(eq(ticketTiers.id, tierId))
                  .returning({ id: ticketTiers.id, availableQuota: ticketTiers.availableQuota })
              : await tx
                  .update(ticketTiers)
                  .set({
                    availableQuota: sql`GREATEST(0, ${ticketTiers.availableQuota} - ${seatQty})`,
                  })
                  .where(eq(ticketTiers.id, tierId))
                  .returning({ id: ticketTiers.id, availableQuota: ticketTiers.availableQuota });

            if (updated) {
              updatedTiers.push(updated);
            }
          }
        }

        const payload: SeatUpdatePayload = {
          eventId: input.eventId,
          seats: sortedSeatIds.map((id) => ({ id, status: 'HELD' as const })),
          tiers: updatedTiers,
          timestamp: serverNow.toISOString(),
        };

        return {
          result: {
            orderId: createdOrder.id,
            orderCode: createdOrder.orderCode,
            expiresAt: expiresAt.toISOString(),
            serverTime: serverNow.toISOString(),
            subtotalIdr,
            serviceFeeIdr,
            totalIdr,
          },
          payload,
        };
      });

      await notifySeatUpdate(onSeatUpdate, committed.payload);
      return committed.result;
    } catch (error) {
      if (error instanceof RetryLazyExpiryError) {
        const released = await expireOrdersOutsideTx(
          db,
          error.orderIds,
          attemptedLazyExpireIds,
          onSeatUpdate,
        );
        if (released || attempt + 1 < MAX_RESERVE_ATTEMPTS) {
          continue;
        }
      }

      if (error instanceof OrderError) {
        throw error;
      }

      const pgErr = extractPgError(error);
      if (pgErr.code === '40P01' && attempt + 1 < MAX_RESERVE_ATTEMPTS) {
        await delayDeadlockRetry();
        continue;
      }

      if (pgErr.code === '23505') {
        if (pgErr.constraint === 'orders_order_code_unique' && attempt + 1 < MAX_RESERVE_ATTEMPTS) {
          continue;
        }

        const [active] = await db
          .select({
            id: orders.id,
            isExpired: sql<boolean>`${orders.expiresAt} <= now()`,
          })
          .from(orders)
          .where(
            and(
              eq(orders.userId, user.id),
              eq(orders.eventId, input.eventId),
              eq(orders.status, 'PENDING'),
            ),
          )
          .limit(1);

        if (active) {
          if (active.isExpired && attempt + 1 < MAX_RESERVE_ATTEMPTS) {
            await expireOrdersOutsideTx(db, [active.id], attemptedLazyExpireIds, onSeatUpdate);
            continue;
          }
          throw new OrderError(
            409,
            'ACTIVE_PENDING_ORDER',
            'You already have an active pending order for this event',
            { activeOrderId: active.id },
          );
        }
      }

      throw error;
    }
  }

  throw new OrderError(409, 'RESERVATION_CONFLICT', 'Unable to complete reservation, please retry');
}

export async function cancelOrder(
  db: Database,
  userId: string,
  orderId: string,
  onSeatUpdate?: OnSeatUpdate,
): Promise<{ orderId: string; orderCode: string; status: 'CANCELLED' }> {
  let committed:
    | { orderId: string; orderCode: string; payload: SeatUpdatePayload }
    | undefined;

  for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt += 1) {
    try {
      committed = await db.transaction(async (tx) => {
        const [lockedOrder] = await tx
          .select({
            id: orders.id,
            orderCode: orders.orderCode,
            userId: orders.userId,
            eventId: orders.eventId,
            status: orders.status,
          })
          .from(orders)
          .where(eq(orders.id, orderId))
          .for('update');

        if (!lockedOrder) {
          throw new OrderError(404, 'ORDER_NOT_FOUND', 'Order not found');
        }
        if (lockedOrder.userId !== userId) {
          throw new OrderError(403, 'FORBIDDEN', 'Forbidden');
        }
        if (lockedOrder.status !== 'PENDING') {
          throw new OrderError(409, 'ORDER_NOT_CANCELLABLE', 'Only PENDING orders can be cancelled');
        }

        const serverNow = await getDbNow(tx);
        const payload = await releasePendingOrderInTx(tx, lockedOrder, 'CANCELLED', serverNow);

        return {
          orderId: lockedOrder.id,
          orderCode: lockedOrder.orderCode,
          payload,
        };
      });
      break;
    } catch (error) {
      if (error instanceof OrderError) {
        throw error;
      }
      if (extractPgError(error).code === '40P01' && attempt + 1 < MAX_RESERVE_ATTEMPTS) {
        await delayDeadlockRetry();
        continue;
      }
      throw error;
    }
  }

  if (!committed) {
    throw new OrderError(409, 'RESERVATION_CONFLICT', 'Unable to cancel order, please retry');
  }

  if (committed.payload.seats.length > 0 || committed.payload.tiers.length > 0) {
    await notifySeatUpdate(onSeatUpdate, committed.payload);
  }

  return {
    orderId: committed.orderId,
    orderCode: committed.orderCode,
    status: 'CANCELLED',
  };
}

export async function getOrderById(
  db: Database,
  userId: string,
  orderId: string,
  onSeatUpdate?: OnSeatUpdate,
): Promise<OrderDetailResult> {
  let [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);

  if (!order) {
    throw new OrderError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }
  if (order.userId !== userId) {
    throw new OrderError(403, 'FORBIDDEN', 'Forbidden');
  }

  const serverNow = await getDbNow(db);
  if (order.status === 'PENDING' && order.expiresAt.getTime() <= serverNow.getTime()) {
    const expiredPayload = await db.transaction((tx) => expireOrderInTx(tx, order!.id));
    if (expiredPayload && (expiredPayload.seats.length > 0 || expiredPayload.tiers.length > 0)) {
      await notifySeatUpdate(onSeatUpdate, expiredPayload);
    }
    const [refreshed] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (refreshed) {
      order = refreshed;
    }
  }

  const [eventRow] = await db
    .select({
      id: events.id,
      slug: events.slug,
      title: events.title,
      venueName: events.venueName,
      city: events.city,
      startAt: events.startAt,
      endAt: events.endAt,
      bannerUrl: events.bannerUrl,
    })
    .from(events)
    .where(eq(events.id, order.eventId))
    .limit(1);

  const itemRows = await db
    .select({
      id: orderItems.id,
      tierId: orderItems.tierId,
      tierName: ticketTiers.name,
      tierType: ticketTiers.type,
      seatId: orderItems.seatId,
      section: seats.section,
      rowLabel: seats.rowLabel,
      seatNumber: seats.seatNumber,
      quantity: orderItems.quantity,
      unitPriceIdr: orderItems.unitPriceIdr,
    })
    .from(orderItems)
    .innerJoin(ticketTiers, eq(ticketTiers.id, orderItems.tierId))
    .leftJoin(seats, eq(seats.id, orderItems.seatId))
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(ticketTiers.sortOrder), asc(seats.section), asc(seats.rowLabel), asc(seats.seatNumber), asc(orderItems.id));

  return {
    id: order.id,
    orderCode: order.orderCode,
    eventId: order.eventId,
    event: eventRow
      ? {
          id: eventRow.id,
          slug: eventRow.slug,
          title: eventRow.title,
          venueName: eventRow.venueName,
          city: eventRow.city,
          startAt: eventRow.startAt.toISOString(),
          endAt: eventRow.endAt.toISOString(),
          bannerUrl: eventRow.bannerUrl,
        }
      : null,
    status: order.status,
    subtotalIdr: order.subtotalIdr,
    serviceFeeIdr: order.serviceFeeIdr,
    totalIdr: order.totalIdr,
    expiresAt: order.expiresAt.toISOString(),
    serverTime: serverNow.toISOString(),
    contactName: order.contactName,
    contactEmail: order.contactEmail,
    paymentProvider: order.paymentProvider,
    paymentRef: order.paymentRef,
    paymentUrl: order.paymentUrl,
    paidAt: order.paidAt ? order.paidAt.toISOString() : null,
    createdAt: order.createdAt.toISOString(),
    items: itemRows.map((row) => ({
      id: row.id,
      tierId: row.tierId,
      tierName: row.tierName,
      tierType: row.tierType,
      seatId: row.seatId,
      seatLabel: formatSeatLabel(row.rowLabel, row.seatNumber),
      section: row.section,
      rowLabel: row.rowLabel,
      seatNumber: row.seatNumber,
      quantity: row.quantity,
      unitPriceIdr: row.unitPriceIdr,
    })),
  };
}

export async function getActivePendingOrder(
  db: Database,
  userId: string,
  eventId: string,
  onSeatUpdate?: OnSeatUpdate,
): Promise<ActivePendingOrderResult> {
  const serverNow = await getDbNow(db);
  const [active] = await db
    .select({
      id: orders.id,
      orderCode: orders.orderCode,
      eventId: orders.eventId,
      status: orders.status,
      subtotalIdr: orders.subtotalIdr,
      serviceFeeIdr: orders.serviceFeeIdr,
      totalIdr: orders.totalIdr,
      expiresAt: orders.expiresAt,
      paymentProvider: orders.paymentProvider,
      paymentRef: orders.paymentRef,
      paymentUrl: orders.paymentUrl,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .where(and(eq(orders.userId, userId), eq(orders.eventId, eventId), eq(orders.status, 'PENDING')))
    .limit(1);

  if (!active) {
    return { order: null, serverTime: serverNow.toISOString() };
  }

  if (active.expiresAt.getTime() <= serverNow.getTime()) {
    const expiredPayload = await db.transaction((tx) => expireOrderInTx(tx, active.id));
    if (expiredPayload && (expiredPayload.seats.length > 0 || expiredPayload.tiers.length > 0)) {
      await notifySeatUpdate(onSeatUpdate, expiredPayload);
    }
    return { order: null, serverTime: serverNow.toISOString() };
  }

  return {
    order: {
      id: active.id,
      orderCode: active.orderCode,
      eventId: active.eventId,
      status: active.status,
      subtotalIdr: active.subtotalIdr,
      serviceFeeIdr: active.serviceFeeIdr,
      totalIdr: active.totalIdr,
      expiresAt: active.expiresAt.toISOString(),
      paymentProvider: active.paymentProvider,
      paymentRef: active.paymentRef,
      paymentUrl: active.paymentUrl,
      createdAt: active.createdAt.toISOString(),
    },
    serverTime: serverNow.toISOString(),
  };
}
