'use client';

import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Lock,
  MapPin,
  Plus,
  QrCode,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EventStatusBadge } from '@/components/organizer-badges';
import { OrganizerGuard } from '@/components/organizer-guard';
import { ApiError, apiFetch } from '@/lib/api';
import {
  formatCategoryLabel,
  formatDateTime,
  formatIdr,
} from '@/lib/format';
import type { OrganizerEventKpi } from '@/lib/types';

function OrganizerDashboardContent() {
  const [events, setEvents] = useState<OrganizerEventKpi[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ events: OrganizerEventKpi[] }>(
        '/api/organizer/events',
      );
      setEvents(data.events);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal memuat daftar event organizer.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchEvents();
  }, [fetchEvents]);

  const totals = useMemo(() => {
    let sold = 0;
    let capacity = 0;
    let revenue = 0;
    let checkedIn = 0;
    let lateReviews = 0;

    for (const ev of events) {
      sold += ev.soldCount;
      capacity += ev.capacity;
      revenue += ev.confirmedGrossRevenueIdr;
      checkedIn += ev.checkedInCount;
      lateReviews += ev.latePaymentReviewCount;
    }

    const occupancyPct =
      capacity > 0 ? ((sold / capacity) * 100).toFixed(1) : '0.0';
    const checkInPct =
      sold > 0 ? ((checkedIn / sold) * 100).toFixed(1) : '0.0';

    return {
      sold,
      capacity,
      occupancyPct,
      revenue,
      checkedIn,
      checkInPct,
      lateReviews,
    };
  }, [events]);

  const handleDelete = async (eventId: string) => {
    setDeletingId(eventId);
    setDeleteError(null);
    try {
      await apiFetch<{ ok: boolean }>(
        `/api/organizer/events/${encodeURIComponent(eventId)}`,
        { method: 'DELETE' },
      );
      setEvents((prev) => prev.filter((item) => item.id !== eventId));
      setConfirmDeleteId(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setDeleteError(err.message);
      } else {
        setDeleteError(
          err instanceof Error ? err.message : 'Gagal menghapus event.',
        );
      }
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-ink">
            Dashboard Organizer
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Pantau penjualan tiket terkonfirmasi, kapasitas venue, tinjauan pembayaran terlambat, dan operasional check-in gerbang.
          </p>
        </div>

        <Link
          href="/organizer/events/new"
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-md bg-vermilion px-5 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Buat Event Baru</span>
        </Link>
      </div>

      {!loading && !error && (
        <section
          aria-label="Ringkasan metrik organizer"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div className="rounded-lg border border-border bg-surface p-4 space-y-1">
            <div className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
              Tiket Terjual / Kapasitas
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums text-ink">
              {totals.sold} / {totals.capacity}
            </div>
            <div className="font-mono text-xs tabular-nums text-ink-secondary">
              Okupansi {totals.occupancyPct}%
            </div>
          </div>

          <div className="rounded-lg border border-border bg-surface p-4 space-y-1">
            <div className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
              Confirmed Gross Revenue
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums text-ink">
              {formatIdr(totals.revenue)}
            </div>
            <div className="text-xs text-ink-secondary">
              Khusus order berstatus PAID
            </div>
          </div>

          <div className="rounded-lg border border-border bg-surface p-4 space-y-1">
            <div className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
              Progres Check-In
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums text-ink">
              {totals.checkedIn} / {totals.sold}
            </div>
            <div className="font-mono text-xs tabular-nums text-ink-secondary">
              {totals.checkInPct}% hadir di gerbang
            </div>
          </div>

          <div
            className={`rounded-lg border p-4 space-y-1 ${
              totals.lateReviews > 0
                ? 'border-warn-ink bg-warn-bg text-warn-ink'
                : 'border-border bg-surface text-ink'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide">
                Late Payment Review
              </span>
              {totals.lateReviews > 0 && (
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums">
              {totals.lateReviews}
            </div>
            <div className="text-xs">
              {totals.lateReviews > 0
                ? 'Perlu penyelesaian offline di detail event'
                : 'Tidak ada order terlambat yang tertunda'}
            </div>
          </div>
        </section>
      )}

      {deleteError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-error-ink/40 bg-error-bg p-4 text-sm text-error-ink"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{deleteError}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeleteError(null)}
            className="text-xs font-semibold underline"
          >
            Tutup
          </button>
        </div>
      )}

      {loading ? (
        <div aria-label="Memuat daftar event organizer" className="space-y-4">
          {[0, 1].map((idx) => (
            <div
              key={idx}
              className="h-36 rounded-lg border border-border bg-surface"
            />
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="rounded-lg border border-error-ink/30 bg-error-bg p-6 text-error-ink"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-display text-base font-bold text-ink">
                  Gagal memuat data organizer
                </h2>
                <p className="mt-0.5 text-sm">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void fetchEvents()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-error-ink bg-surface px-4 text-sm font-semibold text-error-ink hover:bg-muted"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>
      ) : events.length === 0 ? (
        <section className="rounded-lg border border-dashed border-ink/30 bg-surface p-8 text-center space-y-3">
          <h2 className="font-display text-xl font-bold text-ink">
            Belum ada event terdaftar
          </h2>
          <p className="mx-auto max-w-md text-sm text-ink-secondary">
            Mulai buat event baru dengan memilih preset tata letak venue, mengatur kategori harga, dan menerbitkan jadwal.
          </p>
          <div className="pt-1">
            <Link
              href="/organizer/events/new"
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-vermilion px-5 text-sm font-bold text-surface hover:bg-vermilion-hover"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Buat Event Baru</span>
            </Link>
          </div>
        </section>
      ) : (
        <section aria-label="Daftar event organizer" className="space-y-4">
          {events.map((ev) => {
            const occupancy =
              ev.capacity > 0
                ? Math.round((ev.soldCount / ev.capacity) * 100)
                : 0;
            const isConfirmingDelete = confirmDeleteId === ev.id;
            const isDeleting = deletingId === ev.id;

            return (
              <article
                key={ev.id}
                className="rounded-lg border border-border bg-surface p-4 sm:p-5"
              >
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                    <div className="aspect-[16/9] w-full shrink-0 overflow-hidden rounded-md border border-border bg-muted sm:w-40">
                      <img
                        src={ev.bannerUrl}
                        alt={ev.title}
                        width={320}
                        height={180}
                        className="h-full w-full object-cover"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <EventStatusBadge status={ev.status} />
                        <span className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold uppercase text-ink">
                          {formatCategoryLabel(ev.category)}
                        </span>
                        {ev.isDemoProtected && (
                          <span className="inline-flex items-center gap-1 rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary">
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            <span>Demo Dilindungi</span>
                          </span>
                        )}
                        {ev.latePaymentReviewCount > 0 && (
                          <span className="inline-flex items-center gap-1 rounded border border-warn-ink bg-warn-bg px-2 py-0.5 font-mono text-[11px] font-semibold text-warn-ink">
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {ev.latePaymentReviewCount} Late Payment Review
                            </span>
                          </span>
                        )}
                      </div>

                      <h2 className="font-display text-xl font-bold text-ink">
                        <Link
                          href={`/organizer/events/${ev.id}`}
                          className="hover:text-vermilion"
                        >
                          {ev.title}
                        </Link>
                      </h2>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-secondary">
                        <span className="inline-flex items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{formatDateTime(ev.startAt)}</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {ev.venueName}, {ev.city}
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-4 border-t border-border pt-4 lg:items-end lg:border-t-0 lg:pt-0">
                    <div className="grid grid-cols-3 gap-4 text-left sm:gap-6 lg:text-right">
                      <div>
                        <div className="text-[11px] text-ink-secondary">
                          Terjual
                        </div>
                        <div className="font-mono text-sm font-bold tabular-nums text-ink">
                          {ev.soldCount} / {ev.capacity}
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-ink-secondary">
                          {occupancy}%
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ink-secondary">
                          Revenue (PAID)
                        </div>
                        <div className="font-mono text-sm font-bold tabular-nums text-ink">
                          {formatIdr(ev.confirmedGrossRevenueIdr)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ink-secondary">
                          Check-In
                        </div>
                        <div className="font-mono text-sm font-bold tabular-nums text-ink">
                          {ev.checkedInCount} / {ev.soldCount}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/organizer/events/${ev.id}`}
                        className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-ink bg-surface px-3.5 text-xs font-semibold text-ink hover:bg-muted"
                      >
                        Kelola Event
                      </Link>
                      <Link
                        href={`/organizer/events/${ev.id}/checkin`}
                        className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-md bg-ink px-3.5 text-xs font-semibold text-surface hover:bg-vermilion"
                      >
                        <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>QR Scanner</span>
                      </Link>

                      {ev.isDemoProtected ? (
                        <button
                          type="button"
                          disabled
                          title="Event demo dilindungi dan tidak dapat dihapus"
                          className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-md border border-border bg-muted px-3 text-xs font-medium text-ink-secondary opacity-70"
                        >
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Dilindungi</span>
                        </button>
                      ) : isConfirmingDelete ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleDelete(ev.id)}
                            disabled={isDeleting}
                            className="inline-flex min-h-[40px] items-center justify-center rounded-md bg-error-ink px-3 text-xs font-semibold text-surface hover:opacity-90 disabled:opacity-60"
                          >
                            {isDeleting ? 'Menghapus...' : 'Konfirmasi Hapus'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            disabled={isDeleting}
                            className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-border bg-surface px-3 text-xs font-medium text-ink hover:bg-muted"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError(null);
                            setConfirmDeleteId(ev.id);
                          }}
                          className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-md border border-border bg-surface px-3 text-xs font-semibold text-error-ink hover:border-error-ink hover:bg-error-bg"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Hapus</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}

export default function OrganizerDashboardPage() {
  return (
    <OrganizerGuard>
      <OrganizerDashboardContent />
    </OrganizerGuard>
  );
}
