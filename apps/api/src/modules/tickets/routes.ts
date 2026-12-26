import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { checkInVerifySchema } from '@tixflow/shared';
import type { AppConfig } from '../../config.js';
import type { Database } from '../../db/index.js';
import {
  listUserTickets,
  revokeTicket,
  TicketError,
  verifyAndCheckInTicket,
} from './service.js';

export interface TicketRoutesOptions {
  db: Database;
  redis: Redis;
  config: AppConfig;
}

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

function handleTicketError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof TicketError) {
    if (error.retryAfterSeconds !== undefined) {
      reply.header('Retry-After', String(error.retryAfterSeconds));
    }
    return reply.code(error.statusCode).send({
      code: error.code,
      message: error.message,
    });
  }
  throw error;
}

export const ticketRoutes: FastifyPluginAsync<TicketRoutesOptions> = async (fastify, opts) => {
  const { db, redis, config: appConfig } = opts;

  fastify.get(
    '/api/tickets/me',
    { preHandler: [fastify.requireAuth] },
    async (request, reply) => {
      const userTickets = await listUserTickets(db, request.user!.id);
      return reply.code(200).send({ tickets: userTickets });
    },
  );

  fastify.post(
    '/api/organizer/tickets/:id/revoke',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid ticket id' });
      }

      try {
        const ticket = await revokeTicket(db, params.data.id);
        return reply.code(200).send({ ticket });
      } catch (error) {
        return handleTicketError(reply, error);
      }
    },
  );

  fastify.post(
    '/api/checkin/verify',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (request, reply) => {
      const parsed = checkInVerifySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          status: 'INVALID',
          message: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      try {
        const result = await verifyAndCheckInTicket(
          db,
          redis,
          parsed.data,
          request.user!.id,
          request.ip,
          appConfig.qrSigningSecret,
        );
        return reply.code(result.statusCode).send(result.body);
      } catch (error) {
        return handleTicketError(reply, error);
      }
    },
  );
};
