import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { OrderStatus } from '@tixflow/shared';
import type { Database } from '../../db/index.js';
import { orders, paymentWebhookLogs, seats } from '../../db/schema.js';
import { releasePendingOrderInTx } from '../orders/expiry-worker.js';
import {
  getDbNow,
  notifySeatUpdate,
  type OnSeatUpdate,
  type SeatUpdatePayload,
} from '../orders/types.js';
import { PaymentError, type OnOrderPaid, type PaymentProvider } from './provider.js';

export interface ProcessWebhookInput {
  db: Database;
  provider: PaymentProvider;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  parsedBody: unknown;
  onSeatUpdate?: OnSeatUpdate;
  onOrderPaid?: OnOrderPaid;
  onError?: (error: unknown) => void;
}

export interface ProcessWebhookResult {
  ok: true;
  idempotent: boolean;
  webhookStatus: string;
  orderStatus: OrderStatus | null;
  orderId: string | null;
  providerEventId: string;
}

export async function processPaymentWebhook(
  input: ProcessWebhookInput,
): Promise<ProcessWebhookResult> {
  const { db, provider, headers, rawBody, parsedBody, onSeatUpdate, onOrderPaid, onError } = input;

  const verification = provider.verifyWebhook(headers, rawBody, parsedBody);
  if (!verification.valid) {
    throw new PaymentError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
  }

  const parsed = provider.parseWebhook(parsedBody);
  const payloadJson =
    parsedBody && typeof parsedBody === 'object' ? parsedBody : { raw: rawBody };

  const txResult = await db.transaction(async (tx) => {
    // Claim the idempotency key first so concurrent retries block on the unique index
    // and roll back cleanly if processing fails.
    const [insertedLog] = await tx
      .insert(paymentWebhookLogs)
      .values({
        provider: provider.name,
        idempotencyKey: parsed.idempotencyKey,
        orderId: null,
        eventType: parsed.eventType,
        payloadJson,
        resultStatus: 'PROCESSING',
      })
      .onConflictDoNothing({
        target: [paymentWebhookLogs.provider, paymentWebhookLogs.idempotencyKey],
      })
      .returning({ id: paymentWebhookLogs.id });

    if (!insertedLog) {
      const [existingLog] = await tx
        .select({ orderId: paymentWebhookLogs.orderId })
        .from(paymentWebhookLogs)
        .where(
          and(
            eq(paymentWebhookLogs.provider, provider.name),
            eq(paymentWebhookLogs.idempotencyKey, parsed.idempotencyKey),
          ),
        )
        .limit(1);

      let existingStatus: OrderStatus | null = null;
      if (existingLog?.orderId) {
        const [existingOrder] = await tx
          .select({ status: orders.status })
          .from(orders)
          .where(eq(orders.id, existingLog.orderId))
          .limit(1);
        existingStatus = existingOrder?.status ?? null;
      }

      return {
        idempotent: true,
        webhookStatus: 'DUPLICATE',
        orderStatus: existingStatus,
        orderId: existingLog?.orderId ?? null,
        seatPayload: null as SeatUpdatePayload | null,
      };
    }

    const [lockedOrder] = await tx
      .select()
      .from(orders)
      .where(eq(orders.orderCode, parsed.orderCode))
      .for('update');

    if (!lockedOrder) {
      await tx
        .update(paymentWebhookLogs)
        .set({ resultStatus: 'ORDER_NOT_FOUND' })
        .where(eq(paymentWebhookLogs.id, insertedLog.id));

      return {
        idempotent: false,
        webhookStatus: 'ORDER_NOT_FOUND',
        orderStatus: null,
        orderId: null,
        seatPayload: null as SeatUpdatePayload | null,
      };
    }

    if (lockedOrder.paymentProvider !== null && lockedOrder.paymentProvider !== provider.name) {
      await tx
        .update(paymentWebhookLogs)
        .set({ orderId: lockedOrder.id, resultStatus: 'PROVIDER_MISMATCH' })
        .where(eq(paymentWebhookLogs.id, insertedLog.id));

      return {
        idempotent: false,
        webhookStatus: 'PROVIDER_MISMATCH',
        orderStatus: lockedOrder.status,
        orderId: lockedOrder.id,
        seatPayload: null as SeatUpdatePayload | null,
      };
    }

    if (parsed.outcome === 'IGNORED') {
      await tx
        .update(paymentWebhookLogs)
        .set({ orderId: lockedOrder.id, resultStatus: 'IGNORED' })
        .where(eq(paymentWebhookLogs.id, insertedLog.id));

      return {
        idempotent: false,
        webhookStatus: 'IGNORED',
        orderStatus: lockedOrder.status,
        orderId: lockedOrder.id,
        seatPayload: null as SeatUpdatePayload | null,
      };
    }

    if (
      parsed.outcome === 'PAID' &&
      parsed.amountIdr !== undefined &&
      parsed.amountIdr !== lockedOrder.totalIdr
    ) {
      await tx
        .update(paymentWebhookLogs)
        .set({ orderId: lockedOrder.id, resultStatus: 'AMOUNT_MISMATCH' })
        .where(eq(paymentWebhookLogs.id, insertedLog.id));

      return {
        idempotent: false,
        webhookStatus: 'AMOUNT_MISMATCH',
        orderStatus: lockedOrder.status,
        orderId: lockedOrder.id,
        seatPayload: null as SeatUpdatePayload | null,
      };
    }

    const serverNow = await getDbNow(tx);
    let webhookStatus = `NOOP_ALREADY_${lockedOrder.status}`;
    let nextOrderStatus: OrderStatus = lockedOrder.status;
    let seatPayload: SeatUpdatePayload | null = null;

    if (lockedOrder.status === 'PENDING') {
      if (parsed.outcome === 'PAID') {
        if (lockedOrder.expiresAt.getTime() <= serverNow.getTime()) {
          // Hold expired before settlement arrived; release seats instead of marking SOLD.
          seatPayload = await releasePendingOrderInTx(tx, lockedOrder, 'EXPIRED', serverNow);
          await tx
            .update(orders)
            .set({ status: 'LATE_PAYMENT_REVIEW', paidAt: serverNow })
            .where(eq(orders.id, lockedOrder.id));
          webhookStatus = 'LATE_PAYMENT_REVIEW';
          nextOrderStatus = 'LATE_PAYMENT_REVIEW';
        } else {
          const heldSeats = await tx
            .select({ id: seats.id })
            .from(seats)
            .where(and(eq(seats.heldByOrderId, lockedOrder.id), eq(seats.status, 'HELD')))
            .orderBy(asc(seats.id))
            .for('update');

          const heldSeatIds = heldSeats.map((seat) => seat.id);
          if (heldSeatIds.length > 0) {
            await tx
              .update(seats)
              .set({
                status: 'SOLD',
                heldUntil: null,
                version: sql`${seats.version} + 1`,
              })
              .where(inArray(seats.id, heldSeatIds));
          }

          const [updatedOrder] = await tx
            .update(orders)
            .set({ status: 'PAID', paidAt: serverNow })
            .where(eq(orders.id, lockedOrder.id))
            .returning();

          if (onOrderPaid && updatedOrder) {
            await onOrderPaid(tx, updatedOrder);
          }

          seatPayload = {
            eventId: lockedOrder.eventId,
            seats: heldSeatIds.map((id) => ({ id, status: 'SOLD' as const })),
            tiers: [],
            timestamp: serverNow.toISOString(),
          };
          webhookStatus = 'PROCESSED_PAID';
          nextOrderStatus = 'PAID';
        }
      } else {
        seatPayload = await releasePendingOrderInTx(tx, lockedOrder, parsed.outcome, serverNow);
        webhookStatus = parsed.outcome === 'FAILED' ? 'PROCESSED_FAILED' : 'PROCESSED_EXPIRED';
        nextOrderStatus = parsed.outcome;
      }
    } else if (lockedOrder.status === 'EXPIRED' && parsed.outcome === 'PAID') {
      // Never reclaim seats on a late payment; route to manual offline review instead.
      await tx
        .update(orders)
        .set({ status: 'LATE_PAYMENT_REVIEW', paidAt: serverNow })
        .where(eq(orders.id, lockedOrder.id));
      webhookStatus = 'LATE_PAYMENT_REVIEW';
      nextOrderStatus = 'LATE_PAYMENT_REVIEW';
    }

    await tx
      .update(paymentWebhookLogs)
      .set({ orderId: lockedOrder.id, resultStatus: webhookStatus })
      .where(eq(paymentWebhookLogs.id, insertedLog.id));

    return {
      idempotent: false,
      webhookStatus,
      orderStatus: nextOrderStatus,
      orderId: lockedOrder.id,
      seatPayload,
    };
  });

  if (
    txResult.seatPayload &&
    (txResult.seatPayload.seats.length > 0 || txResult.seatPayload.tiers.length > 0)
  ) {
    await notifySeatUpdate(onSeatUpdate, txResult.seatPayload, onError);
  }

  return {
    ok: true,
    idempotent: txResult.idempotent,
    webhookStatus: txResult.webhookStatus,
    orderStatus: txResult.orderStatus,
    orderId: txResult.orderId,
    providerEventId: parsed.idempotencyKey,
  };
}
