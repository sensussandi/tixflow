import { API_BASE_URL } from './api';
import type {
  SseConnectionState,
  SseSnapshotPayload,
  SseUpdatePayload,
} from './types';

export interface EventSeatStreamHandlers {
  onSnapshot?: (payload: SseSnapshotPayload) => void;
  onUpdate?: (payload: SseUpdatePayload) => void;
  onConnectionChange?: (state: SseConnectionState) => void;
}

const INITIAL_RETRY_DELAY_MS = 1_500;
const MAX_RETRY_DELAY_MS = 10_000;

export function subscribeEventSeats(
  eventId: string,
  handlers: EventSeatStreamHandlers,
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  let disposed = false;
  let source: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;

  const streamUrl = `${API_BASE_URL}/api/events/${encodeURIComponent(eventId)}/stream`;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const closeSource = () => {
    if (source) {
      source.close();
      source = null;
    }
  };

  const scheduleReconnect = () => {
    if (disposed || retryTimer !== null) {
      return;
    }
    const delay = Math.min(
      MAX_RETRY_DELAY_MS,
      INITIAL_RETRY_DELAY_MS * Math.pow(1.5, retryAttempt),
    );
    retryAttempt += 1;
    handlers.onConnectionChange?.('reconnecting');
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (disposed) {
      return;
    }
    clearRetryTimer();
    closeSource();

    handlers.onConnectionChange?.(retryAttempt > 0 ? 'reconnecting' : 'connecting');

    const nextSource = new EventSource(streamUrl, { withCredentials: true });
    source = nextSource;

    nextSource.addEventListener('open', () => {
      if (disposed || source !== nextSource) {
        return;
      }
      retryAttempt = 0;
      handlers.onConnectionChange?.('connected');
    });

    nextSource.addEventListener('snapshot', (event) => {
      if (disposed || source !== nextSource) {
        return;
      }
      try {
        const parsed = JSON.parse((event as MessageEvent<string>).data) as SseSnapshotPayload;
        retryAttempt = 0;
        handlers.onConnectionChange?.('connected');
        handlers.onSnapshot?.(parsed);
      } catch {
        // Ignore malformed SSE frames so the stream stays alive.
      }
    });

    nextSource.addEventListener('update', (event) => {
      if (disposed || source !== nextSource) {
        return;
      }
      try {
        const parsed = JSON.parse((event as MessageEvent<string>).data) as SseUpdatePayload;
        handlers.onUpdate?.(parsed);
      } catch {
        // Ignore malformed SSE frames so the stream stays alive.
      }
    });

    nextSource.addEventListener('error', () => {
      if (disposed || source !== nextSource) {
        return;
      }
      if (nextSource.readyState === EventSource.CLOSED) {
        scheduleReconnect();
      } else {
        handlers.onConnectionChange?.('reconnecting');
      }
    });
  };

  connect();

  return () => {
    disposed = true;
    clearRetryTimer();
    closeSource();
  };
}
