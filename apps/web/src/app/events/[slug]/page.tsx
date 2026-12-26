'use client';

import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { TicketSelector } from '@/components/ticket-selector';
import { ApiError, apiFetch } from '@/lib/api';
import { formatCategoryLabel, formatDateTime, formatIdr } from '@/lib/format';
import { subscribeEventSeats } from '@/lib/sse';
import type {
  ActivePendingOrder,
  ActivePendingOrderResponse,
  EventDetailResponse,
  EventSummary,
  SeatView,
  SseConnectionState,
  TicketTier,
} from '@/lib/types';

function ConnectionStatusBadge({ state }: { state: SseConnectionState }) {
  const dotClass =
    state === 'connected'
      ? 'bg-success-ink'
      : state === 'reconnecting'
        ? 'bg-held-border'
        : 'bg-ink-secondary';

  const label =
    state === 'connected'
      ? 'Live'
      : state === 'reconnecting'
        ? 'Menghubungkan ulang'
        : 'Menyambungkan';

  return (
    <span
      role="status"
      aria-live="polite"
      className="inline-flex items-center gap-2 rounded border border-border bg-surface px-2.5 py-1 font-mono text-[11px] font-semibold text-ink"
    >
      <span className={`h-2 w-2 rounded-full ${dotClass}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export default function EventDetailPage() {
  const params = useParams<{ slug: string }>();
  const slug = Array.isArray(params?.slug) ? params.slug[0] : params?.slug;
  const { user } = useAuth();

  const [event, setEvent] = useState<EventSummary | null>(null);
  const [tiers, setTiers] = useState<TicketTier[]>([]);
  const [seats, setSeats] = useState<SeatView[]>([]);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [activeOrder, setActiveOrder] = useState<ActivePendingOrder | null>(null);
  const [connectionState, setConnectionState] =
    useState<SseConnectionState>('connecting');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status?: number; message: string } | null>(
    null,
  );

  const loadEventDetail = useCallback(async () => {
    if (!slug) {
      return;
    }
    try {
      const data = await apiFetch<EventDetailResponse>(
        `/api/events/${encodeURIComponent(slug)}`,
      );
      setEvent(data.event);
      setTiers(data.tiers);
      setSeats(data.seats);
      setServerOffsetMs(Date.parse(data.serverTime) - Date.now());
      setError(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ status: err.status, message: err.message });
      } else {
        setError({
          message:
            err instanceof Error
              ? err.message
              : 'Gagal memuat detail event. Silakan coba lagi.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    setLoading(true);
    void loadEventDetail();
  }, [loadEventDetail]);

  const loadActiveOrder = useCallback(async (eventId: string) => {
    if (!user) {
      setActiveOrder(null);
      return;
    }
    try {
      const res = await apiFetch<ActivePendingOrderResponse>(
        `/api/orders/active?eventId=${encodeURIComponent(eventId)}`,
      );
      setServerOffsetMs(Date.parse(res.serverTime) - Date.now());
      setActiveOrder(res.order);
    } catch {
      setActiveOrder(null);
    }
  }, [user]);

  useEffect(() => {
    if (!event?.id) {
      return;
    }
    void loadActiveOrder(event.id);
  }, [event?.id, loadActiveOrder]);

  useEffect(() => {
    if (!event?.id) {
      return;
    }

    const unsubscribe = subscribeEventSeats(event.id, {
      onConnectionChange: (state) => setConnectionState(state),
      onSnapshot: (snapshot) => {
        setSeats(snapshot.seats);
        setTiers(snapshot.tiers);
        setServerOffsetMs(Date.parse(snapshot.serverTime) - Date.now());
      },
      onUpdate: (update) => {
        if (update.seats.length > 0) {
          const seatStatusMap = new Map(update.seats.map((s) => [s.id, s.status]));
          setSeats((prev) =>
            prev.map((seat) => {
              const nextStatus = seatStatusMap.get(seat.id);
              return nextStatus
                ? { ...seat, effectiveStatus: nextStatus }
                : seat;
            }),
          );
        }

        if (update.tiers.length > 0) {
          const tierQuotaMap = new Map(
            update.tiers.map((t) => [t.id, t.availableQuota]),
          );
          setTiers((prev) =>
            prev.map((tier) => {
              const nextQuota = tierQuotaMap.get(tier.id);
              return nextQuota !== undefined
                ? { ...tier, availableQuota: nextQuota }
                : tier;
            }),
          );
        }
      },
    });

    return () => unsubscribe();
  }, [event?.id]);

  const liveCapacity = useMemo(() => {
    if (!event) {
      return { total: 0, available: 0 };
    }
    const active = tiers.filter((t) => t.isActive);
    if (active.length === 0) {
      return { total: event.totalCapacity, available: event.availableCapacity };
    }
    return {
      total: active.reduce((sum, t) => sum + t.totalQuota, 0),
      available: active.reduce((sum, t) => sum + t.availableQuota, 0),
    };
  }, [event, tiers]);

  const handleRefresh = useCallback(async () => {
    await loadEventDetail();
    if (event?.id) {
      await loadActiveOrder(event.id);
    }
  }, [loadEventDetail, loadActiveOrder, event?.id]);

  if (loading) {
    return (
      <div className="space-y-6" aria-label="Memuat detail event">
        <div className="h-5 w-32 rounded bg-muted" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_1fr]">
          <div className="aspect-[16/9] rounded-lg bg-muted" />
          <div className="space-y-4">
            <div className="h-6 w-24 rounded bg-muted" />
            <div className="h-10 w-3/4 rounded bg-muted" />
            <div className="h-20 w-full rounded bg-muted" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !event) {
    return (
      <div className="mx-auto max-w-xl py-8">
        <div
          role="alert"
          className="rounded-lg border border-error-ink/30 bg-error-bg p-6 text-error-ink"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div className="space-y-3">
              <h1 className="font-display text-xl font-bold text-ink">
                {error?.status === 404
                  ? 'Event tidak ditemukan'
                  : 'Gagal memuat detail event'}
              </h1>
              <p className="text-sm">
                {error?.status === 404
                  ? 'Event yang Anda cari mungkin sudah dihapus atau belum dipublikasikan.'
                  : error?.message ?? 'Terjadi kesalahan saat mengambil data event.'}
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Link
                  href="/"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-ink px-4 text-sm font-semibold text-surface hover:bg-vermilion"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Kembali ke Katalog</span>
                </Link>
                {error?.status !== 404 && (
                  <button
                    type="button"
                    onClick={() => void loadEventDetail()}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-error-ink bg-surface px-4 text-sm font-semibold text-error-ink hover:bg-muted"
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    <span>Coba Lagi</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-semibold text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Semua Event</span>
        </Link>

        <ConnectionStatusBadge state={connectionState} />
      </div>

      <section className="grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-start">
        <div className="overflow-hidden rounded-lg border-[1.5px] border-ink bg-muted">
          <img
            src={event.bannerUrl}
            alt={event.title}
            width={1200}
            height={675}
            fetchPriority="high"
            className="aspect-[16/9] h-full w-full object-cover"
          />
        </div>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-ink">
              {formatCategoryLabel(event.category)}
            </span>
            {event.status === 'SOLD_OUT' && (
              <span className="rounded border border-ink bg-ink px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-surface">
                Habis
              </span>
            )}
            {event.status === 'ENDED' && (
              <span className="rounded border border-border bg-sold-bg px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-sold-ink">
                Selesai
              </span>
            )}
            {event.status === 'DRAFT' && (
              <span className="rounded border border-held-border bg-held-bg px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-held-ink">
                Draft
              </span>
            )}
          </div>

          <h1 className="font-display text-3xl font-bold leading-tight tracking-tight text-ink sm:text-4xl">
            {event.title}
          </h1>

          <p className="text-sm leading-relaxed text-ink-secondary sm:text-base">
            {event.description}
          </p>

          <dl className="space-y-2 border-t border-border pt-4 text-sm text-ink">
            <div className="flex items-start gap-2.5">
              <Calendar className="mt-0.5 h-4 w-4 shrink-0 text-vermilion" aria-hidden="true" />
              <div>
                <dt className="sr-only">Jadwal</dt>
                <dd className="font-medium">{formatDateTime(event.startAt)}</dd>
                <dd className="text-xs text-ink-secondary">
                  Selesai {formatDateTime(event.endAt)}
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-vermilion" aria-hidden="true" />
              <div>
                <dt className="sr-only">Lokasi</dt>
                <dd className="font-medium">{event.venueName}</dd>
                <dd className="text-xs text-ink-secondary">{event.city}</dd>
              </div>
            </div>
          </dl>

          <div className="flex flex-wrap items-baseline justify-between gap-4 border-t border-border pt-4 font-mono tabular-nums">
            <div>
              <div className="font-sans text-xs text-ink-secondary">Harga mulai</div>
              <div className="text-xl font-bold text-ink">
                {formatIdr(event.minPriceIdr)}
              </div>
            </div>
            <div className="text-right">
              <div className="font-sans text-xs text-ink-secondary">Kapasitas tersisa</div>
              <div className="text-lg font-bold text-ink">
                {liveCapacity.available} / {liveCapacity.total}
              </div>
            </div>
          </div>
        </div>
      </section>

      <TicketSelector
        event={event}
        tiers={tiers}
        seats={seats}
        activeOrder={activeOrder}
        serverOffsetMs={serverOffsetMs}
        onRefreshEvent={handleRefresh}
        onActiveOrderChanged={setActiveOrder}
      />
    </div>
  );
}
