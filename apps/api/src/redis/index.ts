import { Redis, type RedisOptions } from 'ioredis';
import { config } from '../config.js';

export function createRedisClient(
  url = config.redisUrl,
  options: RedisOptions = {},
): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    ...options,
  });
}

export function seatUpdatesChannel(eventId: string): string {
  return `tixflow:events:${eventId}:seats`;
}
