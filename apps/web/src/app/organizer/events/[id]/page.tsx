'use client';

import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  ExternalLink,
  MapPin,
  QrCode,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  EventStatusBadge,
  OrderStatusBadge,
  TicketStatusBadge,
} from '@/components/organizer-badges';
import { OrganizerGuard } from '@/components/organizer-guard';
import { ApiError, apiFetch } from '@/lib/api';
import {
  formatCategoryLabel,
  formatDateTime,
  formatIdr,
  formatSeatCode,
} from '@/lib/format';
import type {
  OrganizerEventDetailResponse,
  OrganizerOrderItem,
  TicketStatus,
} from '@/lib/types';

function OrganizerEventDetailContent({ eventId }: { eventId: string }) {
  const [detail, setDetail] = useState<OrganizerEventDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [statusUpdating, setStatusUpdating] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);

  const [orderFilter, setOrderFilter] = useState<'ALL' | 'LATE_PAYMENT_REVIEW'>(
    'ALL',
  );
  const [resolvingOrder, setResolvingOrder] =
    useState<OrganizerOrderItem | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [resolvingSubmit, setResolvingSubmit] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [ticketQuery, setTicketQuery] = useState('');
  const [ticketStatusFilter, setTicketStatusFilter] = useState<
    'ALL' | TicketStatus
  >('ALL');
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const fetchDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<OrganizerEventDetailResponse>(
        `/api/organizer/events/${encodeURIComponent(eventId)}`,
      );
      setDetail(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal memuat detail event organizer.',
      );
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void fetchDetail();
  }, [fetchDetail]);

  useEffect(() => {
    if (!resolvingOrder) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !resolvingSubmit) {
        setResolvingOrder(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resolvingOrder, resolvingSubmit]);

  const handleStatusChange = async (nextStatus: 'PUBLISHED' | 'ENDED') => {
    setStatusUpdating(true);
    setActionError(null);
    try {
      await apiFetch(
        `/api/organizer/events/${encodeURIComponent(eventId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      setConfirmEnd(false);
      await fetchDetail();
    } catch (err) {
      setActionError(
        err instanceof ApiError
          ? err.message
          : 'Gagal memperbarui status event.',
      );
    } finally {
      setStatusUpdating(false);
    }
  };

  const handleResolveSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!resolvingOrder) {
      return;
    }
    const trimmed = resolutionNote.trim();
    if (trimmed.length < 3) {
      setResolveError('Catatan penyelesaian minimal 3 karakter.');
      return;
    }

    setResolvingSubmit(true);
    setResolveError(null);
    try {
      await apiFetch(
        `/api/organizer/orders/${encodeURIComponent(resolvingOrder.id)}/resolve-late-payment`,
        {
          method: 'POST',
          body: JSON.stringify({ resolutionNote: trimmed }),
        },
      );
      setResolvingOrder(null);
      setResolutionNote('');
      await fetchDetail();
    } catch (err) {
      setResolveError(
        err instanceof ApiError
          ? err.message
          : 'Gagal menyelesaikan order late payment.',
      );
    } finally {
      setResolvingSubmit(false);
    }
  };

  const handleRevokeTicket = async (ticketId: string) => {
    setRevokingId(ticketId);
    setActionError(null);
    try {
      await apiFetch(
        `/api/organizer/tickets/${encodeURIComponent(ticketId)}/revoke`,
        { method: 'POST' },
      );
      setConfirmRevokeId(null);
      await fetchDetail();
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Gagal membatalkan tiket.',
      );
    } finally {
      setRevokingId(null);
    }
  };

  const filteredOrders = useMemo(() => {
    if (!detail) {
      return [];
    }
    if (orderFilter === 'LATE_PAYMENT_REVIEW') {
      return detail.orders.filter(
        (order) => order.status === 'LATE_PAYMENT_REVIEW',
      );
    }
    return detail.orders;
  }, [detail, orderFilter]);

  const filteredTickets = useMemo(() => {
    if (!detail) {
      return [];
    }
    const q = ticketQuery.trim().toLowerCase();
    return detail.tickets.filter((ticket) => {
      if (
        ticketStatusFilter !== 'ALL' &&
        ticket.status !== ticketStatusFilter
      ) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        ticket.ticketCode.toLowerCase().includes(q) ||
        ticket.ownerName.toLowerCase().includes(q) ||
        ticket.ownerEmail.toLowerCase().includes(q)
      );
    });
  }, [detail, ticketQuery, ticketStatusFilter]);

  if (loading) {
    return (
      <div className="space-y-6" aria-label="Memuat detail event organizer">
        <div className="h-10 w-64 rounded bg-muted" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-24 rounded-lg border border-border bg-surface"
            />
          ))}
        </div>
        <div className="h-64 rounded-lg border border-border bg-surface" />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Link
          href="/organizer"
          className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Dashboard</span>
        </Link>
        <div
          role="alert"
          className="rounded-lg border border-error-ink/30 bg-error-bg p-6 text-error-ink"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <h1 className="font-display text-lg font-bold text-ink">
                  Gagal memuat detail event
                </h1>
                <p className="mt-0.5 text-sm">
                  {error ?? 'Data event tidak ditemukan.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void fetchDetail()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-error-ink bg-surface px-4 text-sm font-semibold text-error-ink hover:bg-muted"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Coba Lagi</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { event, tiers, orders, tickets } = detail;
  const occupancyPct =
    event.capacity > 0
      ? ((event.soldCount / event.capacity) * 100).toFixed(1)
      : '0.0';
  const checkInPct =
    event.soldCount > 0
      ? ((event.checkedInCount / event.soldCount) * 100).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-6">
      <div className="space-y-4 border-b border-border pb-5">
        <Link
          href="/organizer"
          className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Dashboard Organizer</span>
        </Link>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <EventStatusBadge status={event.status} />
              <span className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold uppercase text-ink">
                {formatCategoryLabel(event.category)}
              </span>
              {event.latePaymentReviewCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded border border-warn-ink bg-warn-bg px-2 py-0.5 font-mono text-[11px] font-semibold text-warn-ink">
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  <span>
                    {event.latePaymentReviewCount} Late Payment Review
                  </span>
                </span>
              )}
            </div>

            <h1 className="font-display text-3xl font-bold tracking-tight text-ink">
              {event.title}
            </h1>

            <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-4 w-4 text-ink" aria-hidden="true" />
                <span>{formatDateTime(event.startAt)}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="h-4 w-4 text-ink" aria-hidden="true" />
                <span>
                  {event.venueName}, {event.city}
                </span>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href={`/organizer/events/${event.id}/checkin`}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-vermilion px-4 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>Buka QR Gate Scanner</span>
            </Link>

            {(event.status === 'PUBLISHED' || event.status === 'SOLD_OUT') && (
              <Link
                href={`/events/${event.slug}`}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md border border-border bg-surface px-4 text-sm font-semibold text-ink hover:border-ink"
              >
                <span>Halaman Publik</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            )}

            {event.status === 'DRAFT' && (
              <button
                type="button"
                disabled={statusUpdating}
                onClick={() => void handleStatusChange('PUBLISHED')}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-ink px-4 text-sm font-semibold text-surface hover:bg-vermilion disabled:opacity-60"
              >
                {statusUpdating ? 'Memproses...' : 'Publikasikan Event'}
              </button>
            )}

            {(event.status === 'PUBLISHED' || event.status === 'SOLD_OUT') &&
              (confirmEnd ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={statusUpdating}
                    onClick={() => void handleStatusChange('ENDED')}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-error-ink px-3.5 text-xs font-semibold text-surface disabled:opacity-60"
                  >
                    {statusUpdating ? 'Mengakhiri...' : 'Konfirmasi Akhiri'}
                  </button>
                  <button
                    type="button"
                    disabled={statusUpdating}
                    onClick={() => setConfirmEnd(false)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-surface px-3 text-xs font-medium text-ink"
                  >
                    Batal
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmEnd(true)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-semibold text-ink hover:border-ink"
                >
                  Akhiri Event
                </button>
              ))}
          </div>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-error-ink/40 bg-error-bg p-4 text-sm text-error-ink"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-xs font-semibold underline"
          >
            Tutup
          </button>
        </div>
      )}

      <section
        aria-label="Ringkasan KPI event"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="rounded-lg border border-border bg-surface p-4 space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
            Terjual / Kapasitas
          </div>
          <div className="font-mono text-2xl font-bold tabular-nums text-ink">
            {event.soldCount} / {event.capacity}
          </div>
          <div className="font-mono text-xs tabular-nums text-ink-secondary">
            Okupansi {occupancyPct}%
          </div>
        </div>

        <div className="rounded-lg border border-border bg-surface p-4 space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
            Confirmed Gross Revenue
          </div>
          <div className="font-mono text-2xl font-bold tabular-nums text-ink">
            {formatIdr(event.confirmedGrossRevenueIdr)}
          </div>
          <div className="text-xs text-ink-secondary">Order status PAID</div>
        </div>

        <div className="rounded-lg border border-border bg-surface p-4 space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
            Progres Check-In
          </div>
          <div className="font-mono text-2xl font-bold tabular-nums text-ink">
            {event.checkedInCount} / {event.soldCount}
          </div>
          <div className="font-mono text-xs tabular-nums text-ink-secondary">
            {checkInPct}% sudah scan masuk
          </div>
        </div>

        <div
          className={`rounded-lg border p-4 space-y-1 ${
            event.latePaymentReviewCount > 0
              ? 'border-warn-ink bg-warn-bg text-warn-ink'
              : 'border-border bg-surface text-ink'
          }`}
        >
          <div className="text-xs font-semibold uppercase tracking-wide">
            Late Payment Review
          </div>
          <div className="font-mono text-2xl font-bold tabular-nums">
            {event.latePaymentReviewCount}
          </div>
          <div className="text-xs">
            {event.latePaymentReviewCount > 0
              ? 'Selesaikan secara offline pada tabel order'
              : 'Tidak ada order terlambat'}
          </div>
        </div>
      </section>

      <section
        aria-label="Rincian penjualan per kategori"
        className="rounded-lg border border-border bg-surface p-5 space-y-4"
      >
        <h2 className="font-display text-lg font-bold text-ink">
          Rincian Penjualan per Tier
        </h2>

        <div className="space-y-4">
          {tiers.map((tier) => {
            const total = tier.totalQuota;
            const soldPct =
              total > 0 ? Math.min(100, (tier.soldCount / total) * 100) : 0;
            const heldPct =
              total > 0
                ? Math.min(100 - soldPct, (tier.heldCount / total) * 100)
                : 0;

            return (
              <div
                key={tier.id}
                className="space-y-2 border-b border-border pb-4 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-base font-bold text-ink">
                      {tier.name}
                    </span>
                    <span className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold text-ink">
                      {tier.type}
                    </span>
                    {!tier.isActive && (
                      <span className="font-mono text-[11px] text-ink-secondary">
                        Nonaktif
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-sm font-bold tabular-nums text-ink">
                    {formatIdr(tier.priceIdr)}
                  </span>
                </div>

                <div
                  className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
                  aria-label={`${tier.name}: ${tier.soldCount} terjual, ${tier.heldCount} ditahan dari ${total}`}
                >
                  <div
                    className="bg-ink transition-all"
                    style={{ width: `${soldPct}%` }}
                  />
                  <div
                    className="bg-held-border transition-all"
                    style={{ width: `${heldPct}%` }}
                  />
                </div>

                <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs tabular-nums text-ink-secondary">
                  <span>Terjual: {tier.soldCount}</span>
                  <span>Ditahan: {tier.heldCount}</span>
                  <span>Tersisa: {tier.availableQuota}</span>
                  <span>Total Kapasitas: {total}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section
        aria-label="Pesanan terbaru"
        className="rounded-lg border border-border bg-surface p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Pesanan Terbaru ({orders.length})
            </h2>
            <p className="text-xs text-ink-secondary">
              Order berstatus Late Payment Review ditampilkan di urutan teratas untuk penyelesaian manual.
            </p>
          </div>

          <div
            role="group"
            aria-label="Filter status order"
            className="flex flex-wrap gap-2"
          >
            <button
              type="button"
              aria-pressed={orderFilter === 'ALL'}
              onClick={() => setOrderFilter('ALL')}
              className={`min-h-[40px] rounded-md border px-3 text-xs font-semibold ${
                orderFilter === 'ALL'
                  ? 'border-ink bg-ink text-surface'
                  : 'border-border bg-surface text-ink hover:border-ink'
              }`}
            >
              Semua ({orders.length})
            </button>
            <button
              type="button"
              aria-pressed={orderFilter === 'LATE_PAYMENT_REVIEW'}
              onClick={() => setOrderFilter('LATE_PAYMENT_REVIEW')}
              className={`min-h-[40px] rounded-md border px-3 text-xs font-semibold ${
                orderFilter === 'LATE_PAYMENT_REVIEW'
                  ? 'border-warn-ink bg-warn-bg text-warn-ink'
                  : 'border-border bg-surface text-ink hover:border-ink'
              }`}
            >
              Late Payment Review ({event.latePaymentReviewCount})
            </button>
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-ink-secondary">
            {orderFilter === 'LATE_PAYMENT_REVIEW'
              ? 'Tidak ada pesanan yang memerlukan tinjauan pembayaran terlambat.'
              : 'Belum ada pesanan untuk event ini.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/60 text-xs uppercase text-ink-secondary">
                  <th className="px-3 py-2.5 font-semibold">Kode Order</th>
                  <th className="px-3 py-2.5 font-semibold">Pembeli</th>
                  <th className="px-3 py-2.5 font-semibold">Total</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold">Waktu</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredOrders.map((order) => (
                  <tr
                    key={order.id}
                    className={
                      order.status === 'LATE_PAYMENT_REVIEW'
                        ? 'bg-warn-bg/40'
                        : undefined
                    }
                  >
                    <td className="px-3 py-3 font-mono text-xs font-bold tabular-nums text-ink">
                      {order.orderCode}
                    </td>
                    <td className="px-3 py-3">
                      <div className="font-medium text-ink">
                        {order.contactName}
                      </div>
                      <div className="text-xs text-ink-secondary">
                        {order.contactEmail}
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono text-xs font-bold tabular-nums text-ink">
                      {formatIdr(order.totalIdr)}
                    </td>
                    <td className="px-3 py-3">
                      <OrderStatusBadge status={order.status} />
                      {order.resolutionNote && (
                        <div className="mt-1 max-w-xs text-xs text-ink-secondary">
                          Catatan: {order.resolutionNote}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono text-xs tabular-nums text-ink-secondary">
                      {formatDateTime(order.paidAt ?? order.createdAt)}
                    </td>
                    <td className="px-3 py-3 text-right">
                      {order.status === 'LATE_PAYMENT_REVIEW' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setResolvingOrder(order);
                            setResolutionNote('');
                            setResolveError(null);
                          }}
                          className="inline-flex min-h-[40px] items-center justify-center rounded-md bg-warn-ink px-3 text-xs font-semibold text-surface hover:opacity-90"
                        >
                          Tandai Selesai Offline
                        </button>
                      ) : (
                        <span className="text-xs text-ink-secondary">-</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        aria-label="Daftar tiket peserta"
        className="rounded-lg border border-border bg-surface p-5 space-y-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="font-display text-lg font-bold text-ink">
            Daftar Tiket Peserta ({tickets.length})
          </h2>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative">
              <label htmlFor="attendee-search" className="sr-only">
                Cari kode tiket atau nama peserta
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <input
                id="attendee-search"
                type="search"
                value={ticketQuery}
                onChange={(e) => setTicketQuery(e.target.value)}
                placeholder="Cari kode TIX atau nama..."
                className="min-h-[40px] w-full rounded-md border border-border bg-canvas pl-9 pr-3 text-sm text-ink focus:border-ink sm:w-60"
              />
            </div>

            <select
              aria-label="Filter status tiket peserta"
              value={ticketStatusFilter}
              onChange={(e) =>
                setTicketStatusFilter(e.target.value as 'ALL' | TicketStatus)
              }
              className="min-h-[40px] rounded-md border border-border bg-canvas px-3 text-sm text-ink focus:border-ink"
            >
              <option value="ALL">Semua Status</option>
              <option value="VALID">Valid</option>
              <option value="CHECKED_IN">Sudah Check-In</option>
              <option value="CANCELLED">Dibatalkan</option>
            </select>
          </div>
        </div>

        {filteredTickets.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-ink-secondary">
            {tickets.length === 0
              ? 'Belum ada e-ticket yang diterbitkan untuk event ini.'
              : 'Tidak ada tiket yang sesuai dengan pencarian.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/60 text-xs uppercase text-ink-secondary">
                  <th className="px-3 py-2.5 font-semibold">Kode Tiket</th>
                  <th className="px-3 py-2.5 font-semibold">Pemilik</th>
                  <th className="px-3 py-2.5 font-semibold">Tier / Kursi</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredTickets.map((ticket) => {
                  const seatDisplay =
                    ticket.rowLabel && ticket.seatNumber !== null
                      ? `${ticket.section ?? ''} ${formatSeatCode(ticket.rowLabel, ticket.seatNumber)}`.trim()
                      : 'Kuota';
                  const isConfirming = confirmRevokeId === ticket.id;
                  const isRevoking = revokingId === ticket.id;

                  return (
                    <tr key={ticket.id}>
                      <td className="px-3 py-3 font-mono text-xs font-bold tabular-nums text-ink">
                        {ticket.ticketCode}
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-ink">
                          {ticket.ownerName}
                        </div>
                        <div className="text-xs text-ink-secondary">
                          {ticket.ownerEmail}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-ink">
                          {ticket.tierName}
                        </div>
                        <div className="font-mono text-xs text-ink-secondary">
                          {seatDisplay}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <TicketStatusBadge status={ticket.status} />
                        {ticket.checkedInAt && (
                          <div className="mt-1 font-mono text-[11px] tabular-nums text-ink-secondary">
                            Scan: {formatDateTime(ticket.checkedInAt)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {ticket.status === 'VALID' ? (
                          isConfirming ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isRevoking}
                                onClick={() => void handleRevokeTicket(ticket.id)}
                                className="inline-flex min-h-[40px] items-center justify-center rounded-md bg-error-ink px-3 text-xs font-semibold text-surface disabled:opacity-60"
                              >
                                {isRevoking
                                  ? 'Membatalkan...'
                                  : 'Konfirmasi Revoke'}
                              </button>
                              <button
                                type="button"
                                disabled={isRevoking}
                                onClick={() => setConfirmRevokeId(null)}
                                className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-ink"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(ticket.id)}
                              className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-border bg-surface px-3 text-xs font-semibold text-error-ink hover:border-error-ink hover:bg-error-bg"
                            >
                              Revoke Tiket
                            </button>
                          )
                        ) : (
                          <span className="text-xs text-ink-secondary">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {resolvingOrder && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="resolve-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <div className="w-full max-w-md rounded-lg border-[1.5px] border-ink bg-surface p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="resolve-modal-title"
                  className="font-display text-xl font-bold text-ink"
                >
                  Tandai Selesai Offline
                </h2>
                <p className="mt-0.5 font-mono text-xs text-ink-secondary">
                  {resolvingOrder.orderCode} ({formatIdr(resolvingOrder.totalIdr)})
                </p>
              </div>
              <button
                type="button"
                aria-label="Tutup dialog"
                disabled={resolvingSubmit}
                onClick={() => setResolvingOrder(null)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-border text-ink hover:bg-muted"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-ink-secondary">
              Pembayaran masuk setelah batas reservasi berakhir dan kursi/kuota sudah dilepas. Catat tindak lanjut offline (misalnya refund bank atau penerbitan manual).
            </p>

            <form onSubmit={handleResolveSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="resolution-note-input"
                  className="block text-xs font-semibold text-ink"
                >
                  Catatan Penyelesaian (Wajib)
                </label>
                <textarea
                  id="resolution-note-input"
                  required
                  minLength={3}
                  maxLength={1000}
                  rows={3}
                  value={resolutionNote}
                  onChange={(e) => setResolutionNote(e.target.value)}
                  placeholder="Contoh: Dana dikembalikan via transfer BCA ref #123456 atas konfirmasi pembeli."
                  className="mt-1.5 w-full rounded-md border border-border bg-canvas p-3 text-sm text-ink focus:border-ink"
                />
              </div>

              {resolveError && (
                <div
                  role="alert"
                  className="rounded-md border border-error-ink/30 bg-error-bg p-3 text-xs text-error-ink"
                >
                  {resolveError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={resolvingSubmit}
                  onClick={() => setResolvingOrder(null)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-medium text-ink hover:bg-muted"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={resolvingSubmit}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-ink px-4 text-sm font-semibold text-surface hover:bg-vermilion disabled:opacity-60"
                >
                  {resolvingSubmit ? 'Menyimpan...' : 'Simpan Penyelesaian'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function OrganizerEventDetailPage() {
  const params = useParams<{ id: string }>();
  const eventId = typeof params?.id === 'string' ? params.id : undefined;

  return (
    <OrganizerGuard>
      {eventId ? (
        <OrganizerEventDetailContent eventId={eventId} />
      ) : (
        <div className="text-sm text-ink-secondary">ID event tidak valid.</div>
      )}
    </OrganizerGuard>
  );
}
