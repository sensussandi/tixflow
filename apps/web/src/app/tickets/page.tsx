'use client';

import { AlertCircle, Printer, RefreshCw, Ticket } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { TicketCard } from '@/components/ticket-card';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import type { TicketStatus, UserTicketItem } from '@/lib/types';

type StatusFilter = 'ALL' | TicketStatus;

export default function MyTicketsPage() {
  const { user, loading: authLoading } = useAuth();

  const [tickets, setTickets] = useState<UserTicketItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [eventFilter, setEventFilter] = useState<string>('ALL');

  const loadTickets = useCallback(async () => {
    try {
      const data = await apiFetch<{ tickets: UserTicketItem[] }>('/api/tickets/me');
      setTickets(data.tickets);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Gagal memuat daftar e-ticket Anda. Silakan coba lagi.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading) {
      return;
    }
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void loadTickets();
  }, [authLoading, user, loadTickets]);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      ALL: tickets.length,
      VALID: 0,
      CHECKED_IN: 0,
      CANCELLED: 0,
    };
    for (const ticket of tickets) {
      counts[ticket.status] += 1;
    }
    return counts;
  }, [tickets]);

  const eventOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const ticket of tickets) {
      if (!map.has(ticket.eventId)) {
        map.set(ticket.eventId, ticket.event.title);
      }
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [tickets]);

  const filteredTickets = useMemo(() => {
    return tickets.filter((ticket) => {
      if (statusFilter !== 'ALL' && ticket.status !== statusFilter) {
        return false;
      }
      if (eventFilter !== 'ALL' && ticket.eventId !== eventFilter) {
        return false;
      }
      return true;
    });
  }, [tickets, statusFilter, eventFilter]);

  const groupedByEvent = useMemo(() => {
    const groups = new Map<
      string,
      {
        eventId: string;
        event: UserTicketItem['event'];
        tickets: UserTicketItem[];
      }
    >();

    for (const ticket of filteredTickets) {
      const existing = groups.get(ticket.eventId);
      if (existing) {
        existing.tickets.push(ticket);
      } else {
        groups.set(ticket.eventId, {
          eventId: ticket.eventId,
          event: ticket.event,
          tickets: [ticket],
        });
      }
    }

    return Array.from(groups.values());
  }, [filteredTickets]);

  if (authLoading || loading) {
    return (
      <div className="space-y-6" aria-label="Memuat daftar e-ticket">
        <div className="h-9 w-48 rounded bg-muted" />
        <div className="space-y-4">
          <div className="h-56 rounded-lg border border-border bg-surface" />
          <div className="h-56 rounded-lg border border-border bg-surface" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-lg py-8">
        <div className="rounded-lg border-[1.5px] border-ink bg-surface p-6 text-center space-y-4">
          <h1 className="font-display text-2xl font-bold text-ink">
            Masuk untuk Melihat E-Ticket
          </h1>
          <p className="text-sm text-ink-secondary">
            E-ticket QR terikat dengan akun pembeli yang melakukan transaksi.
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-1">
            <Link
              href="/login?next=%2Ftickets"
              className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-5 text-sm font-bold text-surface hover:bg-vermilion-hover"
            >
              Masuk ke Akun
            </Link>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-muted"
            >
              Jelajahi Event
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="no-print print:hidden flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-ink">
            Tiket Saya
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Tunjukkan QR Code pada kartu tiket saat check-in di gerbang event.
          </p>
        </div>

        {tickets.length > 0 && (
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-ink px-4 text-sm font-semibold text-surface transition-colors hover:bg-vermilion"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Cetak / Simpan PDF</span>
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="no-print print:hidden rounded-lg border border-error-ink/30 bg-error-bg p-5 text-error-ink"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-display text-base font-bold text-ink">
                  Gagal memuat e-ticket
                </h2>
                <p className="text-sm">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void loadTickets();
              }}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-md border border-error-ink bg-surface px-4 text-sm font-semibold text-error-ink hover:bg-muted"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Coba Lagi</span>
            </button>
          </div>
        </div>
      )}

      {!error && tickets.length === 0 && (
        <section
          aria-label="Belum ada tiket"
          className="rounded-lg border border-border bg-surface p-8 text-center space-y-4"
        >
          <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-border bg-muted text-ink">
            <Ticket className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h2 className="font-display text-xl font-bold text-ink">
              Belum ada e-ticket aktif
            </h2>
            <p className="mx-auto max-w-md text-sm text-ink-secondary">
              E-ticket QR Anda akan otomatis muncul di halaman ini setelah pembayaran pesanan terkonfirmasi.
            </p>
          </div>
          <div>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-5 text-sm font-bold text-surface hover:bg-vermilion-hover"
            >
              Jelajahi Event
            </Link>
          </div>
        </section>
      )}

      {!error && tickets.length > 0 && (
        <>
          <div className="no-print print:hidden flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div
              role="group"
              aria-label="Filter status tiket"
              className="flex flex-wrap gap-2"
            >
              {(
                [
                  { value: 'ALL', label: 'Semua' },
                  { value: 'VALID', label: 'Berlaku' },
                  { value: 'CHECKED_IN', label: 'Sudah Check-in' },
                  { value: 'CANCELLED', label: 'Dibatalkan' },
                ] as const
              ).map((tab) => {
                const active = statusFilter === tab.value;
                return (
                  <button
                    key={tab.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(tab.value)}
                    className={`inline-flex min-h-[40px] items-center gap-2 rounded-md border px-3 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-ink bg-ink text-surface'
                        : 'border-border bg-surface text-ink hover:border-ink'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono tabular-nums opacity-80">
                      {statusCounts[tab.value]}
                    </span>
                  </button>
                );
              })}
            </div>

            {eventOptions.length > 1 && (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="tickets-event-filter"
                  className="text-xs font-semibold text-ink-secondary"
                >
                  Event:
                </label>
                <select
                  id="tickets-event-filter"
                  value={eventFilter}
                  onChange={(e) => setEventFilter(e.target.value)}
                  className="min-h-[40px] rounded-md border border-border bg-surface px-3 text-sm text-ink focus:border-ink"
                >
                  <option value="ALL">Semua Event</option>
                  {eventOptions.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {filteredTickets.length === 0 ? (
            <div className="rounded-lg border border-border bg-surface p-6 text-center space-y-3">
              <p className="text-sm text-ink-secondary">
                Tidak ada tiket yang cocok dengan filter yang dipilih.
              </p>
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('ALL');
                  setEventFilter('ALL');
                }}
                className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-ink bg-surface px-4 text-xs font-semibold text-ink hover:bg-muted"
              >
                Tampilkan Semua Tiket
              </button>
            </div>
          ) : (
            <div className="space-y-8">
              {groupedByEvent.map((group) => (
                <section
                  key={group.eventId}
                  aria-label={`Tiket untuk ${group.event.title}`}
                  className="space-y-4"
                >
                  <div className="no-print print:hidden flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-2">
                    <div>
                      <h2 className="font-display text-lg font-bold text-ink">
                        <Link
                          href={`/events/${group.event.slug}`}
                          className="hover:text-vermilion"
                        >
                          {group.event.title}
                        </Link>
                      </h2>
                      <p className="text-xs text-ink-secondary">
                        {formatDateTime(group.event.startAt)} · {group.event.venueName}, {group.event.city}
                      </p>
                    </div>
                    <span className="font-mono text-xs font-semibold tabular-nums text-ink-secondary">
                      {group.tickets.length} tiket
                    </span>
                  </div>

                  <div className="space-y-4">
                    {group.tickets.map((ticket) => (
                      <TicketCard key={ticket.id} ticket={ticket} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
