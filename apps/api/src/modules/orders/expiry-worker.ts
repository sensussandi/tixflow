import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { orderItems, orders, seats, ticketTiers } from '../../db/schema.js';
import {
  compareIds,
  getDbNow,
  notifySeatUpdate,
  type DbTransaction,
  type OnSeatUpdate,
  type SeatUpdatePayload,
  type TierUpdateItem,
} from './types.js';

const SWEEP_BATCH_SIZE = 100;

export async function releasePendingOrderInTx(
  tx: DbTransaction,
  order: { id: string; eventId: string },
  nextStatus: 'EXPIRED' | 'CANCELLED' | 'FAILED',
  serverNow: Date,
): Promise<SeatUpdatePayload> {
  const items = await tx
    .select({
      tierId: orderItems.tierId,
      seatId: orderItems.seatId,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id));

  const quotaQtyByTierId = new Map<string, number>();
  for (const item of items) {
    if (item.seatId === null) {
      quotaQtyByTierId.set(item.tierId, (quotaQtyByTierId.get(item.tierId) ?? 0) + item.quantity);
    }
  }

  // Follow global lock hierarchy (orders -> seats ASC -> ticket_tiers ASC) to avoid deadlocks.
  const heldSeats = await tx
    .select({
      id: seats.id,
      tierId: seats.tierId,
    })
    .from(seats)
    .where(and(eq(seats.heldByOrderId, order.id), eq(seats.status, 'HELD')))
    .orderBy(asc(seats.id))
    .for('update');

  const releasedSeatIds = heldSeats.map((seat) => seat.id);
  const releasedSeatsByTierId = new Map<string, number>();
  for (const seat of heldSeats) {
    releasedSeatsByTierId.set(seat.tierId, (releasedSeatsByTierId.get(seat.tierId) ?? 0) + 1);
  }

  if (releasedSeatIds.length > 0) {
    await tx
      .update(seats)
      .set({
        status: 'AVAILABLE',
        heldByOrderId: null,
        heldUntil: null,
        version: sql`${seats.version} + 1`,
      })
      .where(inArray(seats.id, releasedSeatIds));
  }

  const tierIds = Array.from(
    new Set([...quotaQtyByTierId.keys(), ...releasedSeatsByTierId.keys()]),
  ).sort(compareIds);

  const updatedTiers: TierUpdateItem[] = [];
  for (const tierId of tierIds) {
    const restoreAmount =
      (quotaQtyByTierId.get(tierId) ?? 0) + (releasedSeatsByTierId.get(tierId) ?? 0);
    if (restoreAmount <= 0) {
      continue;
    }

    const [updated] = await tx
      .update(ticketTiers)
      .set({
        availableQuota: sql`LEAST(${ticketTiers.totalQuota}, ${ticketTiers.availableQuota} + ${restoreAmount})`,
      })
      .where(eq(ticketTiers.id, tierId))
      .returning({
        id: ticketTiers.id,
        availableQuota: ticketTiers.availableQuota,
      });

    if (updated) {
      updatedTiers.push(updated);
    }
  }

  await tx
    .update(orders)
    .set({ status: nextStatus })
    .where(eq(orders.id, order.id));

  return {
    eventId: order.eventId,
    seats: releasedSeatIds.map((id) => ({ id, status: 'AVAILABLE' as const })),
    tiers: updatedTiers,
    timestamp: serverNow.toISOString(),
  };
}

export async function expireOrderInTx(
  tx: DbTransaction,
  orderId: string,
): Promise<SeatUpdatePayload | null> {
  const [lockedOrder] = await tx
    .select({
      id: orders.id,
      eventId: orders.eventId,
      status: orders.status,
      isExpired: sql<boolean>`${orders.expiresAt} <= now()`,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .for('update');

  if (!lockedOrder || lockedOrder.status !== 'PENDING' || !lockedOrder.isExpired) {
    return null;
  }

  const serverNow = await getDbNow(tx);
  return releasePendingOrderInTx(tx, lockedOrder, 'EXPIRED', serverNow);
}

export async function sweepExpiredOrders(
  db: Database,
  onSeatUpdate?: OnSeatUpdate,
  onError?: (error: unknown) => void,
): Promise<number> {
  let expiredCount = 0;
  const attemptedIds = new Set<string>();

  while (true) {
    const candidates = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.status, 'PENDING'), lte(orders.expiresAt, sql`now()`)))
      .orderBy(asc(orders.id))
      .limit(SWEEP_BATCH_SIZE);

    const pending = candidates.filter((row) => !attemptedIds.has(row.id));
    if (pending.length === 0) {
      break;
    }

    for (const candidate of pending) {
      attemptedIds.add(candidate.id);
      const payload = await db.transaction((tx) => expireOrderInTx(tx, candidate.id));
      if (payload) {
        expiredCount += 1;
        if (payload.seats.length > 0 || payload.tiers.length > 0) {
          await notifySeatUpdate(onSeatUpdate, payload, onError);
        }
      }
    }
  }

  return expiredCount;
}

export function startExpiryWorker(
  db: Database,
  intervalMs = 10_000,
  onSeatUpdate?: OnSeatUpdate,
  onError?: (error: unknown) => void,
): () => Promise<void> {
  let running = false;
  let stopped = false;
  let activeRun: Promise<void> | null = null;

  const tick = () => {
    if (running || stopped) {
      return;
    }
    running = true;
    activeRun = sweepExpiredOrders(db, onSeatUpdate, onError)
      .then(() => undefined)
      .catch((error) => {
        onError?.(error);
      })
      .finally(() => {
        running = false;
        activeRun = null;
      });
  };

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  return async () => {
    stopped = true;
    clearInterval(timer);
    if (activeRun) {
      await activeRun;
    }
  };
}
