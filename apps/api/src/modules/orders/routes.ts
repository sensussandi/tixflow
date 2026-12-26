import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { reserveOrderSchema } from '@tixflow/shared';
import type { Database } from '../../db/index.js';
import {
  cancelOrder,
  getActivePendingOrder,
  getOrderById,
  reserveOrder,
} from './reserve.js';
import { OrderError, type OnSeatUpdate } from './types.js';

export interface OrderRoutesOptions {
  db: Database;
  redis: Redis;
  onSeatUpdate?: OnSeatUpdate;
}

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

const activeOrderQuerySchema = z.object({
  eventId: z.string().uuid(),
});

function handleOrderError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof OrderError) {
    if (error.retryAfterSeconds !== undefined) {
      reply.header('Retry-After', String(error.retryAfterSeconds));
    }
    const body: Record<string, unknown> = {
      code: error.code,
      message: error.message,
    };
    if (error.unavailableSeatIds !== undefined) {
      body.unavailableSeatIds = error.unavailableSeatIds;
    }
    if (error.unavailableTierIds !== undefined) {
      body.unavailableTierIds = error.unavailableTierIds;
    }
    if (error.activeOrderId !== undefined) {
      body.activeOrderId = error.activeOrderId;
    }
    return reply.code(error.statusCode).send(body);
  }
  throw error;
}

export const orderRoutes: FastifyPluginAsync<OrderRoutesOptions> = async (fastify, opts) => {
  const { db, redis, onSeatUpdate } = opts;

  fastify.post(
    '/api/orders/reserve',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      const parsed = reserveOrderSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      try {
        const result = await reserveOrder(db, redis, request.user!, parsed.data, onSeatUpdate);
        return reply.code(201).send(result);
      } catch (error) {
        return handleOrderError(reply, error);
      }
    },
  );

  fastify.get(
    '/api/orders/active',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      const parsed = activeOrderQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      try {
        const result = await getActivePendingOrder(
          db,
          request.user!.id,
          parsed.data.eventId,
          onSeatUpdate,
        );
        return reply.code(200).send(result);
      } catch (error) {
        return handleOrderError(reply, error);
      }
    },
  );

  fastify.get(
    '/api/orders/:id',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid order id' });
      }

      try {
        const detail = await getOrderById(db, request.user!.id, params.data.id, onSeatUpdate);
        return reply.code(200).send(detail);
      } catch (error) {
        return handleOrderError(reply, error);
      }
    },
  );

  fastify.post(
    '/api/orders/:id/cancel',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid order id' });
      }

      try {
        const result = await cancelOrder(db, request.user!.id, params.data.id, onSeatUpdate);
        return reply.code(200).send(result);
      } catch (error) {
        return handleOrderError(reply, error);
      }
    },
  );
};
