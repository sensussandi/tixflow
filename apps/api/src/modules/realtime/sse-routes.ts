import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../../config.js';
import type { Database } from '../../db/index.js';
import { events } from '../../db/schema.js';
import { EventError, getEventSnapshotById } from '../events/service.js';
import type { SeatUpdatePayload } from '../orders/types.js';
import type { SeatPubSub } from './pubsub.js';

export interface SseRoutesOptions {
  db: Database;
  pubsub: SeatPubSub;
  config: AppConfig;
}

const HEARTBEAT_INTERVAL_MS = 25_000;

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

function formatSseEvent(eventName: string, data: unknown): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

export const sseRoutes: FastifyPluginAsync<SseRoutesOptions> = async (fastify, opts) => {
  const { db, pubsub, config } = opts;
  const activeCleanups = new Set<() => void>();

  // Close open SSE responses before httpServer.close() waits for idle/active sockets.
  fastify.addHook('preClose', async () => {
    for (const cleanup of [...activeCleanups]) {
      cleanup();
    }
  });

  fastify.get('/api/events/:id/stream', async (request, reply) => {
    const params = uuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'Invalid event id' });
    }

    const eventId = params.data.id;
    const viewerRole = request.user?.role ?? null;

    const [eventRow] = await db
      .select({ id: events.id, status: events.status })
      .from(events)
      .where(eq(events.id, eventId))
      .limit(1);

    if (!eventRow || (eventRow.status === 'DRAFT' && viewerRole !== 'ORGANIZER')) {
      return reply.code(404).send({ error: 'Event not found' });
    }

    let closed = false;
    let snapshotSent = false;
    const bufferedUpdates: SeatUpdatePayload[] = [];
    let unsubscribe: (() => Promise<void>) | null = null;
    let heartbeatTimer: NodeJS.Timeout | null = null;

    const writeChunk = (chunk: string): void => {
      if (closed || reply.raw.destroyed || reply.raw.writableEnded) {
        return;
      }
      reply.raw.write(chunk);
    };

    const cleanup = () => {
      if (closed) {
        return;
      }
      closed = true;
      activeCleanups.delete(cleanup);

      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      const unsub = unsubscribe;
      unsubscribe = null;
      if (unsub) {
        void unsub().catch((error) => {
          request.log.error({ err: error, eventId }, 'Failed to unsubscribe SSE listener');
        });
      }

      if (reply.raw.headersSent && !reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.end();
      }
    };

    activeCleanups.add(cleanup);
    request.raw.once('close', cleanup);
    reply.raw.once('close', cleanup);

    try {
      // Subscribe before reading the snapshot so updates committed mid-query are buffered and replayed.
      try {
        unsubscribe = await pubsub.subscribe(eventId, (payload) => {
          if (closed) {
            return;
          }
          if (!snapshotSent) {
            bufferedUpdates.push(payload);
            return;
          }
          writeChunk(formatSseEvent('update', payload));
        });
      } catch (error) {
        request.log.warn({ err: error, eventId }, 'Redis Pub/Sub unavailable; serving snapshot-only SSE');
      }

      if (closed) {
        cleanup();
        return;
      }

      const snapshot = await getEventSnapshotById(db, eventId, viewerRole);
      if (closed) {
        cleanup();
        return;
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': config.webOrigin,
        'Access-Control-Allow-Credentials': 'true',
        Vary: 'Origin',
      });

      writeChunk(formatSseEvent('snapshot', snapshot));
      snapshotSent = true;

      for (const payload of bufferedUpdates) {
        writeChunk(formatSseEvent('update', payload));
      }
      bufferedUpdates.length = 0;

      heartbeatTimer = setInterval(() => {
        writeChunk(': heartbeat\n\n');
      }, HEARTBEAT_INTERVAL_MS);
      heartbeatTimer.unref?.();
    } catch (error) {
      cleanup();
      if (error instanceof EventError && !reply.raw.headersSent) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });
};
