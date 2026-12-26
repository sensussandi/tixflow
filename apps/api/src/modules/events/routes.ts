import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  createEventSchema,
  eventCategorySchema,
  updateEventSchema,
} from '@tixflow/shared';
import type { Database } from '../../db/index.js';
import {
  EventError,
  createOrganizerEvent,
  deleteOrganizerEvent,
  getOrganizerEventDetail,
  getPublicEventBySlug,
  listOrganizerEvents,
  listPublicEvents,
  updateOrganizerEvent,
} from './service.js';

export interface EventRoutesOptions {
  db: Database;
}

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

const slugParamSchema = z.object({
  slug: z.string().trim().min(1).max(180),
});

const dateQuerySchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid date value')
  .transform((value) => new Date(value));

const listEventsQuerySchema = z.object({
  q: z.string().trim().max(160).optional(),
  category: eventCategorySchema.optional(),
  from: dateQuerySchema.optional(),
  to: dateQuerySchema.optional(),
  sort: z.enum(['date', 'price', 'popular']).default('date'),
  status: z.enum(['active', 'ended']).default('active'),
});

function handleEventError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof EventError) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  throw error;
}

export const eventRoutes: FastifyPluginAsync<EventRoutesOptions> = async (fastify, opts) => {
  const { db } = opts;

  fastify.get('/api/events', async (request, reply) => {
    const parsed = listEventsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    const items = await listPublicEvents(db, {
      ...parsed.data,
      sort: parsed.data.sort ?? 'date',
      status: parsed.data.status ?? 'active',
    });
    return reply.code(200).send({ events: items });
  });

  fastify.get('/api/events/:slug', async (request, reply) => {
    const parsed = slugParamSchema.safeParse(request.params);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    try {
      const detail = await getPublicEventBySlug(
        db,
        parsed.data.slug,
        request.user?.role ?? null,
      );
      return reply.code(200).send(detail);
    } catch (error) {
      return handleEventError(reply, error);
    }
  });

  fastify.get(
    '/api/organizer/events',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (_request, reply) => {
      const items = await listOrganizerEvents(db);
      return reply.code(200).send({ events: items });
    },
  );

  fastify.get(
    '/api/organizer/events/:id',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid event id' });
      }

      try {
        const detail = await getOrganizerEventDetail(db, params.data.id);
        return reply.code(200).send(detail);
      } catch (error) {
        return handleEventError(reply, error);
      }
    },
  );

  fastify.post(
    '/api/organizer/events',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (request, reply) => {
      const parsed = createEventSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      try {
        const created = await createOrganizerEvent(db, request.user!.id, parsed.data);
        return reply.code(201).send(created);
      } catch (error) {
        return handleEventError(reply, error);
      }
    },
  );

  fastify.patch(
    '/api/organizer/events/:id',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid event id' });
      }
      const parsed = updateEventSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.flatten(),
        });
      }

      try {
        const updated = await updateOrganizerEvent(db, params.data.id, parsed.data);
        return reply.code(200).send(updated);
      } catch (error) {
        return handleEventError(reply, error);
      }
    },
  );

  fastify.delete(
    '/api/organizer/events/:id',
    { preHandler: [fastify.requireRole('ORGANIZER')] },
    async (request, reply) => {
      const params = uuidParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid event id' });
      }

      try {
        await deleteOrganizerEvent(db, params.data.id);
        return reply.code(200).send({ ok: true });
      } catch (error) {
        return handleEventError(reply, error);
      }
    },
  );
};
