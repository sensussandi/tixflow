import crypto from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  checkoutPaySchema,
  paymentProviderSchema,
  resolveLatePaymentSchema,
  type PaymentProviderName,
} from '@tixflow/shared';
import type { AppConfig } from '../../config.js';
import type { Database } from '../../db/index.js';
import { orders, paymentWebhookLogs } from '../../db/schema.js';
import { releasePendingOrderInTx } from '../orders/expiry-worker.js';
import {
  getDbNow,
  notifySeatUpdate,
  type OnSeatUpdate,
} from '../orders/types.js';
import { MidtransSnapAdapter } from './midtrans-adapter.js';
import {
  PaymentError,
  type OnOrderPaid,
  type OrderRow,
  type PaymentProvider,
} from './provider.js';
import { SimulatorPaymentAdapter } from './simulator-adapter.js';
import { processPaymentWebhook } from './webhook-service.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawWebhookBody?: string;
  }
}

export interface PaymentRoutesOptions {
  db: Database;
  config: AppConfig;
  onSeatUpdate?: OnSeatUpdate;
  onOrderPaid?: OnOrderPaid;
  paymentProviders?: Partial<Record<PaymentProviderName, PaymentProvider>>;
}

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

const paymentRefParamSchema = z.object({
  paymentRef: z.string().trim().min(1).max(128),
});

const simulatorTriggerSchema = z.object({
  paymentRef: z.string().trim().min(1).max(128),
  action: z.enum(['success', 'failed', 'expired', 'duplicate']),
  providerEventId: z.string().trim().min(1).max(255).optional(),
});

const ACTION_MAP = {
  success: { eventType: 'payment.succeeded', outcome: 'PAID' as const },
  failed: { eventType: 'payment.failed', outcome: 'FAILED' as const },
  expired: { eventType: 'payment.expired', outcome: 'EXPIRED' as const },
};

function handlePaymentError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof PaymentError) {
    return reply.code(error.statusCode).send({
      code: error.code,
      message: error.message,
    });
  }
  throw error;
}

function serializeOrder(order: OrderRow) {
  return {
    id: order.id,
    orderCode: order.orderCode,
    userId: order.userId,
    eventId: order.eventId,
    contactName: order.contactName,
    contactEmail: order.contactEmail,
    subtotalIdr: order.subtotalIdr,
    serviceFeeIdr: order.serviceFeeIdr,
    totalIdr: order.totalIdr,
    status: order.status,
    expiresAt: order.expiresAt.toISOString(),
    paymentProvider: order.paymentProvider,
    paymentRef: order.paymentRef,
    paymentUrl: order.paymentUrl,
    paidAt: order.paidAt ? order.paidAt.toISOString() : null,
    resolutionNote: order.resolutionNote,
    resolvedAt: order.resolvedAt ? order.resolvedAt.toISOString() : null,
    createdAt: order.createdAt.toISOString(),
  };
}

async function getLatestSimulatorLog(db: Database, orderId: string) {
  const [log] = await db
    .select({
      idempotencyKey: paymentWebhookLogs.idempotencyKey,
      eventType: paymentWebhookLogs.eventType,
      payloadJson: paymentWebhookLogs.payloadJson,
    })
    .from(paymentWebhookLogs)
    .where(
      and(
        eq(paymentWebhookLogs.provider, 'simulator'),
        eq(paymentWebhookLogs.orderId, orderId),
      ),
    )
    .orderBy(desc(paymentWebhookLogs.processedAt))
    .limit(1);
  return log ?? null;
}

export const paymentRoutes: FastifyPluginAsync<PaymentRoutesOptions> = async (fastify, opts) => {
  const { db, config: appConfig, onSeatUpdate, onOrderPaid } = opts;

  const simulatorAdapter =
    opts.paymentProviders?.simulator instanceof SimulatorPaymentAdapter
      ? opts.paymentProviders.simulator
      : new SimulatorPaymentAdapter({
          webhookSecret: appConfig.simulatorWebhookSecret,
          webOrigin: appConfig.webOrigin,
        });

  const providers: Record<PaymentProviderName, PaymentProvider> = {
    simulator: opts.paymentProviders?.simulator ?? simulatorAdapter,
    midtrans:
      opts.paymentProviders?.midtrans ??
      new MidtransSnapAdapter({
        serverKey: appConfig.midtransServerKey,
        isProduction: appConfig.midtransIsProduction,
      }),
  };

  fastify.post(
    '/api/orders/:id/pay',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid order id' });
      }
      const parsed = checkoutPaySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      const activeProvider = providers[appConfig.paymentProvider];
      const userId = request.user!.id;
      const orderId = params.data.id;

      try {
        const preCheck = await db.transaction(async (tx) => {
          const [lockedOrder] = await tx
            .select()
            .from(orders)
            .where(eq(orders.id, orderId))
            .for('update');

          if (!lockedOrder) {
            throw new PaymentError(404, 'ORDER_NOT_FOUND', 'Order not found');
          }
          if (lockedOrder.userId !== userId) {
            throw new PaymentError(403, 'FORBIDDEN', 'Forbidden');
          }
          if (lockedOrder.status !== 'PENDING') {
            throw new PaymentError(409, 'ORDER_NOT_PAYABLE', 'Only PENDING orders can be paid');
          }

          const serverNow = await getDbNow(tx);
          if (lockedOrder.expiresAt.getTime() <= serverNow.getTime()) {
            const expiredPayload = await releasePendingOrderInTx(
              tx,
              lockedOrder,
              'EXPIRED',
              serverNow,
            );
            return { kind: 'expired' as const, expiredPayload };
          }

          await tx
            .update(orders)
            .set({
              contactName: parsed.data.contactName,
              contactEmail: parsed.data.contactEmail,
            })
            .where(eq(orders.id, lockedOrder.id));

          if (lockedOrder.paymentProvider && lockedOrder.paymentRef && lockedOrder.paymentUrl) {
            return {
              kind: 'existing' as const,
              orderId: lockedOrder.id,
              paymentProvider: lockedOrder.paymentProvider,
              paymentRef: lockedOrder.paymentRef,
              paymentUrl: lockedOrder.paymentUrl,
            };
          }

          return {
            kind: 'create' as const,
            orderId: lockedOrder.id,
            orderCode: lockedOrder.orderCode,
            totalIdr: lockedOrder.totalIdr,
            expiresAt: lockedOrder.expiresAt,
          };
        });

        if (preCheck.kind === 'expired') {
          if (
            preCheck.expiredPayload.seats.length > 0 ||
            preCheck.expiredPayload.tiers.length > 0
          ) {
            await notifySeatUpdate(onSeatUpdate, preCheck.expiredPayload);
          }
          return reply.code(410).send({
            code: 'ORDER_EXPIRED',
            message: 'Order has expired and reserved inventory has been released',
          });
        }

        if (preCheck.kind === 'existing') {
          return reply.code(200).send({
            orderId: preCheck.orderId,
            paymentProvider: preCheck.paymentProvider,
            paymentRef: preCheck.paymentRef,
            paymentUrl: preCheck.paymentUrl,
          });
        }

        // Call external payment gateway outside the DB transaction so row locks stay short.
        let session: { paymentRef: string; paymentUrl: string };
        try {
          session = await activeProvider.createSession({
            orderId: preCheck.orderId,
            orderCode: preCheck.orderCode,
            totalIdr: preCheck.totalIdr,
            contactName: parsed.data.contactName,
            contactEmail: parsed.data.contactEmail,
            expiresAt: preCheck.expiresAt,
          });
        } catch (error) {
          // A concurrent /pay call may have already persisted a session while this request failed.
          const [existing] = await db
            .select({
              paymentProvider: orders.paymentProvider,
              paymentRef: orders.paymentRef,
              paymentUrl: orders.paymentUrl,
            })
            .from(orders)
            .where(eq(orders.id, preCheck.orderId))
            .limit(1);

          if (existing?.paymentProvider && existing.paymentRef && existing.paymentUrl) {
            return reply.code(200).send({
              orderId: preCheck.orderId,
              paymentProvider: existing.paymentProvider,
              paymentRef: existing.paymentRef,
              paymentUrl: existing.paymentUrl,
            });
          }
          throw error;
        }

        const persisted = await db.transaction(async (tx) => {
          const [lockedOrder] = await tx
            .select()
            .from(orders)
            .where(eq(orders.id, preCheck.orderId))
            .for('update');

          if (!lockedOrder) {
            throw new PaymentError(404, 'ORDER_NOT_FOUND', 'Order not found');
          }
          if (lockedOrder.status !== 'PENDING') {
            throw new PaymentError(409, 'ORDER_NOT_PAYABLE', 'Only PENDING orders can be paid');
          }

          const serverNow = await getDbNow(tx);
          if (lockedOrder.expiresAt.getTime() <= serverNow.getTime()) {
            const expiredPayload = await releasePendingOrderInTx(
              tx,
              lockedOrder,
              'EXPIRED',
              serverNow,
            );
            return { kind: 'expired' as const, expiredPayload };
          }

          if (lockedOrder.paymentProvider && lockedOrder.paymentRef && lockedOrder.paymentUrl) {
            return {
              kind: 'saved' as const,
              orderId: lockedOrder.id,
              paymentProvider: lockedOrder.paymentProvider,
              paymentRef: lockedOrder.paymentRef,
              paymentUrl: lockedOrder.paymentUrl,
            };
          }

          await tx
            .update(orders)
            .set({
              paymentProvider: activeProvider.name,
              paymentRef: session.paymentRef,
              paymentUrl: session.paymentUrl,
            })
            .where(eq(orders.id, lockedOrder.id));

          return {
            kind: 'saved' as const,
            orderId: lockedOrder.id,
            paymentProvider: activeProvider.name,
            paymentRef: session.paymentRef,
            paymentUrl: session.paymentUrl,
          };
        });

        if (persisted.kind === 'expired') {
          if (
            persisted.expiredPayload.seats.length > 0 ||
            persisted.expiredPayload.tiers.length > 0
          ) {
            await notifySeatUpdate(onSeatUpdate, persisted.expiredPayload);
          }
          return reply.code(410).send({
            code: 'ORDER_EXPIRED',
            message: 'Order has expired and reserved inventory has been released',
          });
        }

        return reply.code(200).send({
          orderId: persisted.orderId,
          paymentProvider: persisted.paymentProvider,
          paymentRef: persisted.paymentRef,
          paymentUrl: persisted.paymentUrl,
        });
      } catch (error) {
        return handlePaymentError(reply, error);
      }
    },
  );

  fastify.get(
    '/api/simulator/sessions/:paymentRef',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      if (appConfig.paymentProvider !== 'simulator') {
        return reply.code(404).send({ error: 'Payment simulator is disabled' });
      }

      const params = paymentRefParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid paymentRef' });
      }

      const [order] = await db
        .select()
        .from(orders)
        .where(eq(orders.paymentRef, params.data.paymentRef))
        .limit(1);

      if (!order) {
        return reply.code(404).send({ error: 'Payment session not found' });
      }
      if (order.userId !== request.user!.id) {
        return reply.code(403).send({ error: 'Forbidden' });
      }

      const lastLog = await getLatestSimulatorLog(db, order.id);

      return reply.code(200).send({
        orderId: order.id,
        orderCode: order.orderCode,
        totalIdr: order.totalIdr,
        status: order.status,
        expiresAt: order.expiresAt.toISOString(),
        contactName: order.contactName,
        contactEmail: order.contactEmail,
        paymentRef: order.paymentRef,
        lastProviderEventId: lastLog?.idempotencyKey ?? null,
      });
    },
  );

  fastify.post(
    '/api/simulator/trigger',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      if (appConfig.paymentProvider !== 'simulator') {
        return reply.code(404).send({ error: 'Payment simulator is disabled' });
      }

      const parsed = simulatorTriggerSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      const [order] = await db
        .select()
        .from(orders)
        .where(eq(orders.paymentRef, parsed.data.paymentRef))
        .limit(1);

      if (!order) {
        return reply.code(404).send({ error: 'Payment session not found' });
      }
      if (order.userId !== request.user!.id) {
        return reply.code(403).send({ error: 'Forbidden' });
      }

      let providerEventId: string;
      let eventType: string;
      let outcome: 'PAID' | 'FAILED' | 'EXPIRED';

      if (parsed.data.action === 'duplicate') {
        const lastLog = await getLatestSimulatorLog(db, order.id);
        const resolvedId = parsed.data.providerEventId ?? lastLog?.idempotencyKey;
        if (!resolvedId) {
          return reply.code(409).send({
            code: 'NO_PREVIOUS_WEBHOOK',
            message: 'No previous webhook event exists to duplicate',
          });
        }
        providerEventId = resolvedId;
        eventType = lastLog?.eventType ?? 'payment.succeeded';
        const lastOutcome = (lastLog?.payloadJson as { outcome?: unknown } | null)?.outcome;
        outcome =
          lastOutcome === 'FAILED' || lastOutcome === 'EXPIRED' ? lastOutcome : 'PAID';
      } else {
        providerEventId = parsed.data.providerEventId ?? `sim-evt-${crypto.randomUUID()}`;
        eventType = ACTION_MAP[parsed.data.action].eventType;
        outcome = ACTION_MAP[parsed.data.action].outcome;
      }

      const payload = {
        provider_event_id: providerEventId,
        order_code: order.orderCode,
        event_type: eventType,
        outcome,
      };
      const rawBody = JSON.stringify(payload);
      const signature = simulatorAdapter.signPayload(rawBody);

      try {
        const result = await processPaymentWebhook({
          db,
          provider: providers.simulator,
          headers: { 'x-simulator-signature': signature },
          rawBody,
          parsedBody: payload,
          onSeatUpdate,
          onOrderPaid,
          onError: (err) => request.log.error(err),
        });

        return reply.code(200).send({
          webhookStatus: result.webhookStatus,
          idempotent: result.idempotent,
          orderStatus: result.orderStatus,
          providerEventId: result.providerEventId,
        });
      } catch (error) {
        return handlePaymentError(reply, error);
      }
    },
  );

  // Scope raw JSON body capture strictly to webhooks so other routes keep default parsing.
  await fastify.register(async (webhookScope) => {
    webhookScope.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (request, body, done) => {
        const raw = typeof body === 'string' ? body : body.toString('utf8');
        request.rawWebhookBody = raw;
        if (raw.length === 0) {
          done(null, {});
          return;
        }
        try {
          done(null, JSON.parse(raw));
        } catch (err) {
          const parseErr = err as Error & { statusCode?: number };
          parseErr.statusCode = 400;
          done(parseErr, undefined);
        }
      },
    );

    webhookScope.post('/api/webhooks/payment/:provider', async (request, reply) => {
      const rawProvider = (request.params as { provider?: string }).provider;
      const providerResult = paymentProviderSchema.safeParse(rawProvider);
      if (!providerResult.success || providerResult.data !== appConfig.paymentProvider) {
        return reply.code(404).send({ error: 'Unknown payment provider' });
      }

      const provider = providers[providerResult.data];
      const rawBody = request.rawWebhookBody ?? JSON.stringify(request.body ?? {});

      try {
        const result = await processPaymentWebhook({
          db,
          provider,
          headers: request.headers,
          rawBody,
          parsedBody: request.body,
          onSeatUpdate,
          onOrderPaid,
          onError: (err) => request.log.error(err),
        });

        return reply.code(200).send(result);
      } catch (error) {
        return handlePaymentError(reply, error);
      }
    });
  });

  fastify.post(
    '/api/organizer/orders/:id/resolve-late-payment',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid order id' });
      }
      const parsed = resolveLatePaymentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      try {
        const updatedOrder = await db.transaction(async (tx) => {
          const [lockedOrder] = await tx
            .select()
            .from(orders)
            .where(eq(orders.id, params.data.id))
            .for('update');

          if (!lockedOrder) {
            throw new PaymentError(404, 'ORDER_NOT_FOUND', 'Order not found');
          }
          if (lockedOrder.status !== 'LATE_PAYMENT_REVIEW') {
            throw new PaymentError(
              409,
              'ORDER_NOT_IN_LATE_PAYMENT_REVIEW',
              'Only orders in LATE_PAYMENT_REVIEW can be resolved offline',
            );
          }

          const serverNow = await getDbNow(tx);
          const [updated] = await tx
            .update(orders)
            .set({
              status: 'RESOLVED_OFFLINE',
              resolutionNote: parsed.data.resolutionNote,
              resolvedAt: serverNow,
            })
            .where(eq(orders.id, lockedOrder.id))
            .returning();

          return updated!;
        });

        return reply.code(200).send({ order: serializeOrder(updatedOrder) });
      } catch (error) {
        return handlePaymentError(reply, error);
      }
    },
  );
};
