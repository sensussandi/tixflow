'use client';

import { AlertCircle, Clock, Minus, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { MAX_TICKETS_PER_ORDER } from '@tixflow/shared';
import { ApiError, apiFetch } from '@/lib/api';
import {
  calculateServiceFee,
  formatCountdown,
  formatIdr,
  formatSeatCode,
} from '@/lib/format';
import type {
  ActivePendingOrder,
  EventSummary,
  ReserveOrderResponse,
  SeatView,
  TicketTier,
} from '@/lib/types';
import { useAuth } from './auth-provider';
import { SeatMap } from './seat-map';

export interface TicketSelectorProps {
  event: EventSummary;
  tiers: TicketTier[];
  seats: SeatView[];
  activeOrder: ActivePendingOrder | null;
  serverOffsetMs: number;
  onRefreshEvent: () => void | Promise<void>;
  onActiveOrderChanged: (order: ActivePendingOrder | null) => void;
}

export function TicketSelector({
  event,
  tiers,
  seats,
  activeOrder,
  serverOffsetMs,
  onRefreshEvent,
  onActiveOrderChanged,
}: TicketSelectorProps) {
  const router = useRouter();
  const { user } = useAuth();

  const [selectedSeatIds, setSelectedSeatIds] = useState<string[]>([]);
  const [quotaCounts, setQuotaCounts] = useState<Record<string, number>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reserving, setReserving] = useState(false);
  const [cancellingOrder, setCancellingOrder] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const activeTiers = useMemo(
    () =>
      [...tiers]
        .filter((tier) => tier.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [tiers],
  );

  const tiersById = useMemo(
    () => new Map(activeTiers.map((tier) => [tier.id, tier])),
    [activeTiers],
  );

  const seatsById = useMemo(
    () => new Map(seats.map((seat) => [seat.id, seat])),
    [seats],
  );

  const seatedTiers = useMemo(
    () => activeTiers.filter((tier) => tier.type === 'SEATED'),
    [activeTiers],
  );

  const quotaTiers = useMemo(
    () => activeTiers.filter((tier) => tier.type === 'QUOTA'),
    [activeTiers],
  );

  // Drop locally selected seats if real-time SSE marks them HELD or SOLD.
  useEffect(() => {
    setSelectedSeatIds((prev) => {
      if (prev.length === 0) {
        return prev;
      }
      const removedCodes: string[] = [];
      const next = prev.filter((id) => {
        const seat = seatsById.get(id);
        if (!seat || seat.effectiveStatus !== 'AVAILABLE') {
          if (seat) {
            removedCodes.push(formatSeatCode(seat.rowLabel, seat.seatNumber));
          }
          return false;
        }
        return true;
      });
      if (removedCodes.length > 0) {
        setNotice(
          `Kursi ${removedCodes.join(', ')} baru saja tidak tersedia dan dihapus dari pilihan Anda.`,
        );
      }
      return next.length === prev.length ? prev : next;
    });
  }, [seatsById]);

  // Clamp selected quota quantities if live remaining quota decreases.
  useEffect(() => {
    setQuotaCounts((prev) => {
      let changed = false;
      const next: Record<string, number> = { ...prev };
      for (const tier of quotaTiers) {
        const current = next[tier.id] ?? 0;
        if (current > tier.availableQuota) {
          next[tier.id] = Math.max(0, tier.availableQuota);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [quotaTiers]);

  // Tick countdown when an active PENDING order exists.
  useEffect(() => {
    if (!activeOrder) {
      return;
    }
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [activeOrder]);

  const activeOrderRemainingMs = activeOrder
    ? Date.parse(activeOrder.expiresAt) - (nowMs + serverOffsetMs)
    : 0;

  useEffect(() => {
    if (!activeOrder || activeOrderRemainingMs > 0) {
      return;
    }
    onActiveOrderChanged(null);
    void onRefreshEvent();
  }, [activeOrder, activeOrderRemainingMs, onActiveOrderChanged, onRefreshEvent]);

  const selectedQuotaTotal = useMemo(
    () =>
      quotaTiers.reduce((sum, tier) => sum + (quotaCounts[tier.id] ?? 0), 0),
    [quotaTiers, quotaCounts],
  );

  const totalSelectedTickets = selectedSeatIds.length + selectedQuotaTotal;
  const canSelectMore = totalSelectedTickets < MAX_TICKETS_PER_ORDER;

  const isPurchasable = event.status === 'PUBLISHED' && !activeOrder;

  const handleToggleSeat = useCallback(
    (seatId: string) => {
      if (!isPurchasable) {
        return;
      }
      setErrorMessage(null);
      setNotice(null);

      setSelectedSeatIds((prev) => {
        if (prev.includes(seatId)) {
          return prev.filter((id) => id !== seatId);
        }
        const seat = seatsById.get(seatId);
        if (!seat || seat.effectiveStatus !== 'AVAILABLE') {
          return prev;
        }
        if (prev.length + selectedQuotaTotal >= MAX_TICKETS_PER_ORDER) {
          return prev;
        }
        return [...prev, seatId];
      });
    },
    [isPurchasable, seatsById, selectedQuotaTotal],
  );

  const handleChangeQuota = (tier: TicketTier, delta: number) => {
    if (!isPurchasable) {
      return;
    }
    setErrorMessage(null);
    setNotice(null);

    setQuotaCounts((prev) => {
      const current = prev[tier.id] ?? 0;
      const otherTickets = totalSelectedTickets - current;
      const maxForTier = Math.min(
        tier.availableQuota,
        MAX_TICKETS_PER_ORDER - otherTickets,
      );
      const nextValue = Math.max(0, Math.min(maxForTier, current + delta));
      if (nextValue === current) {
        return prev;
      }
      return { ...prev, [tier.id]: nextValue };
    });
  };

  const selectedSeatsDetailed = useMemo(
    () =>
      selectedSeatIds
        .map((id) => {
          const seat = seatsById.get(id);
          if (!seat) {
            return null;
          }
          const tier = tiersById.get(seat.tierId);
          return {
            id: seat.id,
            code: formatSeatCode(seat.rowLabel, seat.seatNumber),
            section: seat.section,
            tierName: tier?.name ?? seat.section,
            priceIdr: tier?.priceIdr ?? 0,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => a.code.localeCompare(b.code)),
    [selectedSeatIds, seatsById, tiersById],
  );

  const selectedQuotaLines = useMemo(
    () =>
      quotaTiers
        .map((tier) => ({
          tier,
          quantity: quotaCounts[tier.id] ?? 0,
        }))
        .filter((item) => item.quantity > 0),
    [quotaTiers, quotaCounts],
  );

  const subtotalIdr = useMemo(() => {
    const seatsSum = selectedSeatsDetailed.reduce((sum, item) => sum + item.priceIdr, 0);
    const quotaSum = selectedQuotaLines.reduce(
      (sum, item) => sum + item.tier.priceIdr * item.quantity,
      0,
    );
    return seatsSum + quotaSum;
  }, [selectedSeatsDetailed, selectedQuotaLines]);

  const serviceFeeIdr = calculateServiceFee(subtotalIdr);
  const totalIdr = subtotalIdr + serviceFeeIdr;

  const handleCancelActiveOrder = async () => {
    if (!activeOrder) {
      return;
    }
    setCancellingOrder(true);
    setErrorMessage(null);
    setNotice(null);
    try {
      await apiFetch<{ orderId: string; status: string }>(
        `/api/orders/${activeOrder.id}/cancel`,
        { method: 'POST' },
      );
      onActiveOrderChanged(null);
      setNotice(`Pesanan ${activeOrder.orderCode} dibatalkan dan kursi dilepas kembali.`);
      await onRefreshEvent();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Gagal membatalkan pesanan aktif.',
      );
    } finally {
      setCancellingOrder(false);
    }
  };

  const handleReserve = async () => {
    if (totalSelectedTickets === 0 || !isPurchasable) {
      return;
    }
    if (!user) {
      router.push(`/login?next=${encodeURIComponent(`/events/${event.slug}`)}`);
      return;
    }

    setReserving(true);
    setErrorMessage(null);
    setNotice(null);

    try {
      const payload = {
        eventId: event.id,
        seatIds: selectedSeatIds,
        quotaItems: selectedQuotaLines.map((line) => ({
          tierId: line.tier.id,
          quantity: line.quantity,
        })),
      };

      const res = await apiFetch<ReserveOrderResponse>('/api/orders/reserve', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      router.push(`/checkout/${res.orderId}`);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'ACTIVE_PENDING_ORDER' && err.activeOrderId) {
          setErrorMessage(
            'Anda masih memiliki pesanan menunggu pembayaran untuk event ini. Lanjutkan checkout atau batalkan pesanan sebelumnya.',
          );
          await onRefreshEvent();
        } else if (err.status === 401) {
          router.push(`/login?next=${encodeURIComponent(`/events/${event.slug}`)}`);
          return;
        } else if (err.status === 409) {
          setErrorMessage(
            err.message ||
              'Sebagian kursi atau kuota baru saja dipilih pembeli lain. Peta kursi telah diperbarui.',
          );
          if (err.unavailableSeatIds && err.unavailableSeatIds.length > 0) {
            const blocked = new Set(err.unavailableSeatIds);
            setSelectedSeatIds((prev) => prev.filter((id) => !blocked.has(id)));
          }
          await onRefreshEvent();
        } else {
          setErrorMessage(err.message);
        }
      } else {
        setErrorMessage('Gagal membuat reservasi. Silakan coba lagi.');
      }
    } finally {
      setReserving(false);
    }
  };

  return (
    <div className="space-y-5">
      {activeOrder && activeOrderRemainingMs > 0 && (
        <div
          role="status"
          className="rounded-lg border-[1.5px] border-held-border bg-held-bg p-4 text-held-ink"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-display text-sm font-bold text-ink">
                <Clock className="h-4 w-4 text-held-border" aria-hidden="true" />
                <span>Anda memiliki pesanan aktif ({activeOrder.orderCode})</span>
              </div>
              <p className="text-sm text-held-ink">
                Selesaikan pembayaran dalam{' '}
                <span className="font-mono font-bold tabular-nums text-ink">
                  {formatCountdown(activeOrderRemainingMs)}
                </span>{' '}
                sebelum kursi dilepas otomatis.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/checkout/${activeOrder.id}`}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-4 text-sm font-semibold text-surface transition-colors hover:bg-vermilion-hover"
              >
                Lanjutkan Checkout
              </Link>
              <button
                type="button"
                onClick={handleCancelActiveOrder}
                disabled={cancellingOrder}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-held-border bg-surface px-4 text-sm font-semibold text-ink transition-colors hover:bg-muted disabled:opacity-60"
              >
                {cancellingOrder ? 'Membatalkan...' : 'Batalkan Pesanan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-md border border-held-border/40 bg-warn-bg px-4 py-3 text-sm text-held-ink"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Tutup pemberitahuan"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded hover:bg-surface"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-md border border-error-ink/30 bg-error-bg px-4 py-3 text-sm text-error-ink"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="space-y-5 min-w-0">
          {seatedTiers.length > 0 && seats.length > 0 && (
            <SeatMap
              seats={seats}
              tiersById={tiersById}
              selectedSeatIds={selectedSeatIds}
              onToggleSeat={handleToggleSeat}
              canSelectMore={canSelectMore}
              readOnly={!isPurchasable}
            />
          )}

          {quotaTiers.length > 0 && (
            <section
              aria-label="Tiket kategori kuota"
              className="rounded-lg border border-border bg-surface p-4 sm:p-5"
            >
              <div className="mb-4">
                <h2 className="font-display text-lg font-bold text-ink">
                  {seatedTiers.length > 0 ? 'Area Standing / Kuota' : 'Kategori Tiket'}
                </h2>
                <p className="text-sm text-ink-secondary">
                  Pilih jumlah tiket tanpa nomor kursi. Total gabungan maksimal{' '}
                  {MAX_TICKETS_PER_ORDER} tiket per pesanan.
                </p>
              </div>

              <div className="divide-y divide-border border-t border-border">
                {quotaTiers.map((tier) => {
                  const qty = quotaCounts[tier.id] ?? 0;
                  const tierSoldOut = tier.availableQuota <= 0;
                  const disablePlus =
                    !isPurchasable ||
                    tierSoldOut ||
                    !canSelectMore ||
                    qty >= tier.availableQuota;
                  const disableMinus = !isPurchasable || qty <= 0;

                  return (
                    <div
                      key={tier.id}
                      className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-display text-base font-bold text-ink">
                            {tier.name}
                          </h3>
                          {tierSoldOut && (
                            <span className="rounded border border-border bg-sold-bg px-2 py-0.5 font-mono text-[11px] font-semibold uppercase text-sold-ink">
                              Habis
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums">
                          <span className="font-semibold text-ink">
                            {formatIdr(tier.priceIdr)}
                          </span>
                          <span className="text-ink-secondary">
                            Sisa {tier.availableQuota} / {tier.totalQuota}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-start sm:self-center">
                        <button
                          type="button"
                          onClick={() => handleChangeQuota(tier, -1)}
                          disabled={disableMinus}
                          aria-label={`Kurangi tiket ${tier.name}`}
                          className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-border bg-surface text-ink transition-colors hover:border-ink hover:bg-muted disabled:bg-muted disabled:text-ink-secondary disabled:opacity-50"
                        >
                          <Minus className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <span
                          aria-live="polite"
                          className="inline-flex min-w-[2.5rem] justify-center font-mono text-sm font-bold tabular-nums text-ink"
                        >
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleChangeQuota(tier, 1)}
                          disabled={disablePlus}
                          aria-label={`Tambah tiket ${tier.name}`}
                          className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-ink bg-surface text-ink transition-colors hover:bg-ink hover:text-surface disabled:border-border disabled:bg-muted disabled:text-ink-secondary disabled:opacity-50"
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        <aside
          aria-label="Ringkasan pesanan"
          role="region"
          className="rounded-lg border-[1.5px] border-ink bg-surface p-5 lg:sticky lg:top-6"
        >
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">Ringkasan</h2>
            <span className="font-mono text-xs font-semibold tabular-nums text-ink-secondary">
              {totalSelectedTickets} / {MAX_TICKETS_PER_ORDER} tiket
            </span>
          </div>

          {totalSelectedTickets === MAX_TICKETS_PER_ORDER && (
            <p className="mt-2 rounded bg-muted px-2.5 py-1.5 text-xs font-medium text-ink">
              Maksimal {MAX_TICKETS_PER_ORDER} tiket per pesanan telah dipilih.
            </p>
          )}

          <div className="ticket-perforation my-4" aria-hidden="true" />

          {totalSelectedTickets === 0 ? (
            <p className="py-3 text-sm text-ink-secondary">
              {event.status === 'SOLD_OUT'
                ? 'Seluruh tiket untuk event ini telah terjual.'
                : event.status === 'ENDED'
                  ? 'Event ini sudah selesai dan tidak menerima pemesanan baru.'
                  : 'Belum ada tiket dipilih. Pilih kursi atau tambah jumlah kategori di sebelah kiri.'}
            </p>
          ) : (
            <div className="space-y-3 text-sm">
              {selectedSeatsDetailed.length > 0 && (
                <div>
                  <div className="mb-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
                    Kursi dipilih
                  </div>
                  <ul className="space-y-1.5">
                    {selectedSeatsDetailed.map((seat) => (
                      <li
                        key={seat.id}
                        className="flex items-center justify-between gap-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="rounded bg-vermilion px-1.5 py-0.5 font-mono text-xs font-bold tabular-nums text-surface">
                            {seat.code}
                          </span>
                          <span className="truncate text-ink">{seat.tierName}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-xs tabular-nums text-ink">
                            {formatIdr(seat.priceIdr)}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleToggleSeat(seat.id)}
                            aria-label={`Hapus kursi ${seat.code}`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded border border-border text-ink-secondary hover:border-ink hover:text-ink"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {selectedQuotaLines.length > 0 && (
                <div>
                  <div className="mb-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
                    Tiket kuota
                  </div>
                  <ul className="space-y-1.5">
                    {selectedQuotaLines.map(({ tier, quantity }) => (
                      <li
                        key={tier.id}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="truncate text-ink">
                          {tier.name}{' '}
                          <span className="font-mono text-xs text-ink-secondary tabular-nums">
                            ×{quantity}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-xs tabular-nums text-ink">
                          {formatIdr(tier.priceIdr * quantity)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="ticket-perforation my-3" aria-hidden="true" />

              <dl className="space-y-1.5 font-mono text-xs tabular-nums">
                <div className="flex justify-between text-ink-secondary">
                  <dt className="font-sans">Subtotal</dt>
                  <dd className="text-ink">{formatIdr(subtotalIdr)}</dd>
                </div>
                <div className="flex justify-between text-ink-secondary">
                  <dt className="font-sans">Biaya layanan (5%)</dt>
                  <dd className="text-ink">{formatIdr(serviceFeeIdr)}</dd>
                </div>
                <div className="flex justify-between border-t border-border pt-2.5 text-sm font-bold text-ink">
                  <dt className="font-display">Total</dt>
                  <dd>{formatIdr(totalIdr)}</dd>
                </div>
              </dl>
            </div>
          )}

          <div className="mt-5 space-y-2.5">
            <button
              type="button"
              onClick={handleReserve}
              disabled={!isPurchasable || totalSelectedTickets === 0 || reserving}
              className="inline-flex min-h-[46px] w-full items-center justify-center rounded-md bg-vermilion px-4 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover disabled:bg-sold-bg disabled:text-sold-ink"
            >
              {reserving
                ? 'Mengunci tiket...'
                : event.status === 'SOLD_OUT'
                  ? 'Tiket Habis'
                  : event.status === 'ENDED'
                    ? 'Event Selesai'
                    : activeOrder
                      ? 'Selesaikan Pesanan Aktif'
                      : 'Lanjut ke Checkout'}
            </button>

            {isPurchasable && !user && (
              <p className="text-center text-xs text-ink-secondary">
                Anda akan diarahkan ke halaman masuk sebelum mengunci tiket selama 10 menit.
              </p>
            )}
            {isPurchasable && user && (
              <p className="text-center text-xs text-ink-secondary">
                Tiket dikunci selama 10 menit setelah lanjut ke checkout.
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
