export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'
).replace(/\/+$/, '');

export interface ApiErrorBody {
  error?: string;
  code?: string;
  message?: string;
  unavailableSeatIds?: string[];
  unavailableTierIds?: string[];
  activeOrderId?: string;
  details?: unknown;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly unavailableSeatIds?: string[];
  public readonly unavailableTierIds?: string[];
  public readonly activeOrderId?: string;
  public readonly retryAfterSeconds?: number;
  public readonly details?: unknown;

  constructor(
    status: number,
    message: string,
    opts: {
      code?: string;
      unavailableSeatIds?: string[];
      unavailableTierIds?: string[];
      activeOrderId?: string;
      retryAfterSeconds?: number;
      details?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = opts.code ?? `HTTP_${status}`;
    this.unavailableSeatIds = opts.unavailableSeatIds;
    this.unavailableTierIds = opts.unavailableTierIds;
    this.activeOrderId = opts.activeOrderId;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.details = opts.details;
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = path.startsWith('http://') || path.startsWith('https://')
    ? path
    : `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;

  const headers = new Headers(init.headers);
  const hasJsonBody =
    init.body !== undefined &&
    init.body !== null &&
    !(init.body instanceof FormData) &&
    !(init.body instanceof URLSearchParams) &&
    !(init.body instanceof Blob);

  if (hasJsonBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const response = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
    cache: init.cache ?? 'no-store',
  });

  if (response.status === 204) {
    return undefined as T;
  }

  let body: ApiErrorBody | T | null = null;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      body = (await response.json()) as ApiErrorBody | T;
    } catch {
      body = null;
    }
  } else {
    const text = await response.text();
    if (!response.ok) {
      throw new ApiError(response.status, text || `Permintaan gagal (${response.status})`);
    }
    return text as T;
  }

  if (!response.ok) {
    const errBody = (body ?? {}) as ApiErrorBody;
    const retryAfterHeader = response.headers.get('retry-after');
    const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : undefined;
    const message =
      errBody.message ?? errBody.error ?? `Permintaan gagal (status ${response.status})`;

    throw new ApiError(response.status, message, {
      code: errBody.code,
      unavailableSeatIds: errBody.unavailableSeatIds,
      unavailableTierIds: errBody.unavailableTierIds,
      activeOrderId: errBody.activeOrderId,
      retryAfterSeconds:
        retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds)
          ? retryAfterSeconds
          : undefined,
      details: errBody.details,
    });
  }

  return body as T;
}
