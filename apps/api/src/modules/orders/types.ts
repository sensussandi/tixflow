import { sql } from 'drizzle-orm';
import type { SeatStatus } from '@tixflow/shared';
import type { Database } from '../../db/index.js';

export type DbTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbExecutor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;

export interface SeatUpdateItem {
  id: string;
  status: SeatStatus;
}

export interface TierUpdateItem {
  id: string;
  availableQuota: number;
}

export interface SeatUpdatePayload {
  eventId: string;
  seats: SeatUpdateItem[];
  tiers: TierUpdateItem[];
  timestamp: string;
}

export type OnSeatUpdate = (payload: SeatUpdatePayload) => void | Promise<void>;

export interface OrderErrorExtras {
  unavailableSeatIds?: string[];
  unavailableTierIds?: string[];
  activeOrderId?: string;
  retryAfterSeconds?: number;
}

export class OrderError extends Error {
  public readonly unavailableSeatIds?: string[];
  public readonly unavailableTierIds?: string[];
  public readonly activeOrderId?: string;
  public readonly retryAfterSeconds?: number;

  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    extras: OrderErrorExtras = {},
  ) {
    super(message);
    this.name = 'OrderError';
    this.unavailableSeatIds = extras.unavailableSeatIds;
    this.unavailableTierIds = extras.unavailableTierIds;
    this.activeOrderId = extras.activeOrderId;
    this.retryAfterSeconds = extras.retryAfterSeconds;
  }
}

export function compareIds(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

export function extractPgError(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== 'object') {
    return {};
  }
  const direct = error as { code?: unknown; constraint?: unknown; cause?: unknown };
  if (typeof direct.code === 'string') {
    return {
      code: direct.code,
      constraint: typeof direct.constraint === 'string' ? direct.constraint : undefined,
    };
  }
  if (direct.cause && typeof direct.cause === 'object') {
    const cause = direct.cause as { code?: unknown; constraint?: unknown };
    return {
      code: typeof cause.code === 'string' ? cause.code : undefined,
      constraint: typeof cause.constraint === 'string' ? cause.constraint : undefined,
    };
  }
  return {};
}

// Read UTC time formatted by PostgreSQL so expiry checks stay aligned with DB timestamps.
export async function getDbNow(executor: DbExecutor): Promise<Date> {
  const [row] = await executor
    .select({
      now: sql<string>`to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    })
    .from(sql`(SELECT 1) AS _clock`);

  return row?.now ? new Date(row.now) : new Date();
}

export async function notifySeatUpdate(
  onSeatUpdate: OnSeatUpdate | undefined,
  payload: SeatUpdatePayload,
  onError?: (error: unknown) => void,
): Promise<void> {
  if (!onSeatUpdate) {
    return;
  }
  // DB state is already committed, so subscriber errors must not fail the caller.
  try {
    await onSeatUpdate(payload);
  } catch (error) {
    onError?.(error);
  }
}
