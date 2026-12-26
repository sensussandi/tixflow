import type { Redis } from 'ioredis';
import { createRedisClient, seatUpdatesChannel } from '../../redis/index.js';
import type { SeatUpdatePayload } from '../orders/types.js';

export type SeatUpdateListener = (payload: SeatUpdatePayload) => void;

export interface PubSubLogger {
  error: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg?: string) => void;
}

export interface SeatPubSub {
  publish: (payload: SeatUpdatePayload) => Promise<void>;
  subscribe: (eventId: string, listener: SeatUpdateListener) => Promise<() => Promise<void>>;
  close: () => Promise<void>;
}

export function createSeatPubSub(
  redisUrl: string,
  publisher: Redis,
  logger?: PubSubLogger,
): SeatPubSub {
  const listenersByChannel = new Map<string, Set<SeatUpdateListener>>();
  const subscribedChannels = new Set<string>();
  const channelOps = new Map<string, Promise<void>>();

  let subscriber: Redis | null = null;
  let closed = false;

  function ensureSubscriber(): Redis {
    if (subscriber) {
      return subscriber;
    }

    const client = createRedisClient(redisUrl);
    client.on('error', (error) => {
      logger?.error({ err: error }, 'Redis seat subscriber error');
    });
    client.on('message', (channel, rawMessage) => {
      const listeners = listenersByChannel.get(channel);
      if (!listeners || listeners.size === 0) {
        return;
      }

      let payload: SeatUpdatePayload;
      try {
        payload = JSON.parse(rawMessage) as SeatUpdatePayload;
      } catch (error) {
        logger?.warn?.({ err: error, channel }, 'Ignoring malformed seat update message');
        return;
      }

      for (const listener of [...listeners]) {
        try {
          listener(payload);
        } catch (error) {
          logger?.error({ err: error, channel }, 'Seat update listener failed');
        }
      }
    });

    subscriber = client;
    return client;
  }

  // Serialize SUBSCRIBE/UNSUBSCRIBE transitions per channel to avoid concurrent join/leave races.
  function runChannelOp(channel: string, task: () => Promise<void>): Promise<void> {
    const previous = channelOps.get(channel) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    channelOps.set(channel, next);
    void next.finally(() => {
      if (channelOps.get(channel) === next) {
        channelOps.delete(channel);
      }
    });
    return next;
  }

  return {
    async publish(payload: SeatUpdatePayload): Promise<void> {
      if (closed) {
        return;
      }
      try {
        await publisher.publish(seatUpdatesChannel(payload.eventId), JSON.stringify(payload));
      } catch (error) {
        // Post-commit Redis publish failures must not break committed order operations.
        logger?.error({ err: error, eventId: payload.eventId }, 'Failed to publish seat update');
      }
    },

    async subscribe(
      eventId: string,
      listener: SeatUpdateListener,
    ): Promise<() => Promise<void>> {
      if (closed) {
        throw new Error('SeatPubSub is closed');
      }

      const channel = seatUpdatesChannel(eventId);
      let channelListeners = listenersByChannel.get(channel);
      if (!channelListeners) {
        channelListeners = new Set();
        listenersByChannel.set(channel, channelListeners);
      }
      channelListeners.add(listener);

      await runChannelOp(channel, async () => {
        if (closed) {
          return;
        }
        const current = listenersByChannel.get(channel);
        if (current && current.size > 0 && !subscribedChannels.has(channel)) {
          const client = ensureSubscriber();
          await client.subscribe(channel);
          subscribedChannels.add(channel);
        }
      });

      let active = true;
      return async () => {
        if (!active) {
          return;
        }
        active = false;

        const current = listenersByChannel.get(channel);
        if (!current) {
          return;
        }
        current.delete(listener);
        if (current.size > 0) {
          return;
        }

        await runChannelOp(channel, async () => {
          const latest = listenersByChannel.get(channel);
          if (latest && latest.size > 0) {
            return;
          }
          listenersByChannel.delete(channel);
          if (!closed && subscriber && subscribedChannels.has(channel)) {
            try {
              await subscriber.unsubscribe(channel);
            } catch (error) {
              logger?.error({ err: error, channel }, 'Failed to unsubscribe seat channel');
            } finally {
              subscribedChannels.delete(channel);
            }
          }
        });
      };
    },

    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;

      await Promise.allSettled([...channelOps.values()]);
      listenersByChannel.clear();
      subscribedChannels.clear();
      channelOps.clear();

      if (subscriber) {
        const client = subscriber;
        subscriber = null;
        try {
          await client.quit();
        } catch {
          client.disconnect();
        }
      }
    },
  };
}
