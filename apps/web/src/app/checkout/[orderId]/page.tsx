'use client';

import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  MapPin,
  RefreshCw,
  Ticket,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { CountdownTimer } from '@/components/countdown-timer';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDateTime, formatIdr } from '@/lib/format';
import type {
  CancelOrderResponse,
  CheckoutPayResponse,
  OrderDetail,
} from '@/lib/types';

export default function CheckoutPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = Array.isArray(params?.orderId)
    ? params.orderId[0]
    : params?.orderId;
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{
    status?: number;
    message: string;
  } | null>(null);

  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const formInitializedRef = useRef(false);

  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expiredNotice, setExpiredNotice] = useState(false);

  useEffect(() => {
    formInitializedRef.current = false;
  }, [orderId]);

  const loadOrder = useCallback(async () => {
    if (!orderId) {
      return;
    }
    try {
      const data = await apiFetch<OrderDetail>(
        `/api/orders/${encodeURIComponent(orderId)}`,
      );
      setOrder(data);
      setLoadError(null);
      if (!formInitializedRef.current) {
        setContactName(data.contactName || user?.name || '');
        setContactEmail(data.contactEmail || user?.email || '');
        formInitializedRef.current = true;
      }
      if (data.status === 'EXPIRED') {
        setExpiredNotice(true);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setLoadError({ status: err.status, message: err.message });
      } else {
        setLoadError({
          message:
            err instanceof Error
              ? err.message
              : 'Gagal memuat detail pesanan. Silakan coba lagi.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [orderId, user?.name, user?.email]);

  useEffect(() => {
    if (authLoading) {
      return;
    }
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void loadOrder();
  }, [authLoading, user, loadOrder]);

  const handleCountdownExpire = useCallback(() => {
    setExpiredNotice(true);
    void loadOrder();
  }, [loadOrder]);

  const handlePaySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!order || order.status !== 'PENDING') {
      return;
    }

    const trimmedName = contactName.trim();
    const trimmedEmail = contactEmail.trim().toLowerCase();

    if (trimmedName.length < 2) {
      setActionError('Nama pemegang tiket minimal 2 karakter.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setActionError('Masukkan alamat email yang valid.');
      return;
    }

    setSubmitting(true);
    setActionError(null);

    try {
      const res = await apiFetch<CheckoutPayResponse>(
        `/api/orders/${encodeURIComponent(order.id)}/pay`,
        {
          method: 'POST',
          body: JSON.stringify({
            contactName: trimmedName,
            contactEmail: trimmedEmail,
          }),
        },
      );

      if (res.paymentProvider === 'simulator') {
        router.push(`/mock-pay/${encodeURIComponent(res.paymentRef)}`);
        return;
      }

      window.location.assign(res.paymentUrl);
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) {
        setExpiredNotice(true);
        setActionError(
          'Waktu reservasi 10 menit telah habis. Kursi dan kuota telah dilepas kembali.',
        );
        await loadOrder();
      } else if (err instanceof ApiError) {
        setActionError(err.message);
        if (err.status === 409) {
          await loadOrder();
        }
      } else {
        setActionError('Gagal memulai sesi pembayaran. Silakan coba lagi.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!order || order.status !== 'PENDING') {
      return;
    }
    setCancelling(true);
    setActionError(null);

    try {
      await apiFetch<CancelOrderResponse>(
        `/api/orders/${encodeURIComponent(order.id)}/cancel`,
        { method: 'POST' },
      );
      await loadOrder();
    } catch (err) {
      if (err instanceof ApiError) {
        setActionError(err.message);
      } else {
        setActionError('Gagal membatalkan pesanan. Silakan coba lagi.');
      }
    } finally {
      setCancelling(false);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="space-y-6" aria-label="Memuat halaman checkout">
        <div className="h-5 w-40 rounded bg-muted" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_1fr]">
          <div className="h-72 rounded-lg border border-border bg-surface" />
          <div className="h-72 rounded-lg border border-border bg-surface" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-lg py-8">
        <div className="rounded-lg border-[1.5px] border-ink bg-surface p-6 text-center space-y-4">
          <h1 className="font-display text-2xl font-bold text-ink">
            Masuk untuk Melanjutkan Checkout
          </h1>
          <p className="text-sm text-ink-secondary">
            Detail pesanan hanya dapat diakses oleh akun pembeli yang membuat reservasi.
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-1">
            <Link
              href={`/login?next=${encodeURIComponent(`/checkout/${orderId ?? ''}`)}`}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-5 text-sm font-bold text-surface hover:bg-vermilion-hover"
            >
              Masuk ke Akun
            </Link>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-muted"
            >
              Kembali ke Katalog
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (loadError || !order) {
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
                {loadError?.status === 404
                  ? 'Pesanan tidak ditemukan'
                  : loadError?.status === 403
                    ? 'Akses ditolak'
                    : 'Gagal memuat checkout'}
              </h1>
              <p className="text-sm">
                {loadError?.status === 404
                  ? 'Pesanan yang Anda cari tidak tersedia.'
                  : loadError?.status === 403
                    ? 'Pesanan ini dimiliki oleh akun lain.'
                    : loadError?.message ?? 'Terjadi kesalahan saat mengambil data pesanan.'}
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Link
                  href="/"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-ink px-4 text-sm font-semibold text-surface hover:bg-vermilion"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Kembali ke Katalog</span>
                </Link>
                {loadError?.status !== 404 && loadError?.status !== 403 && (
                  <button
                    type="button"
                    onClick={() => {
                      setLoading(true);
                      void loadOrder();
                    }}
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

  const eventHref = order.event ? `/events/${order.event.slug}` : '/';
  const isPaid = order.status === 'PAID';
  const isExpired = order.status === 'EXPIRED' || (order.status === 'PENDING' && expiredNotice);
  const isPending = order.status === 'PENDING' && !expiredNotice;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={eventHref}
          className="inline-flex min-h-[40px] items-center gap-2 text-sm font-semibold text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>{order.event ? 'Kembali ke Halaman Event' : 'Kembali ke Katalog'}</span>
        </Link>

        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded border border-border bg-surface px-2.5 py-1 font-mono text-xs font-semibold tabular-nums text-ink">
            {order.orderCode}
          </span>
          {isPending && (
            <div className="inline-flex items-center gap-2 rounded border-[1.5px] border-ink bg-surface px-3 py-1">
              <Clock className="h-4 w-4 text-vermilion" aria-hidden="true" />
              <span className="text-xs font-medium text-ink-secondary">Sisa waktu</span>
              <CountdownTimer
                expiresAt={order.expiresAt}
                serverTime={order.serverTime}
                onExpire={handleCountdownExpire}
                className="text-sm"
              />
            </div>
          )}
        </div>
      </div>

      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
          Checkout Pesanan
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Periksa rincian tiket dan konfirmasi data kontak penerima e-ticket.
        </p>
      </div>

      {isPaid && (
        <section
          aria-label="Pembayaran berhasil"
          className="rounded-lg border-[1.5px] border-success-ink bg-success-bg p-5 text-success-ink"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="font-display text-lg font-bold text-ink">
                  Pembayaran Berhasil
                </h2>
                <p className="text-sm text-ink">
                  Pesanan {order.orderCode} sudah lunas dan e-ticket QR Anda siap digunakan.
                </p>
              </div>
            </div>
            <Link
              href="/tickets"
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-md bg-vermilion px-5 text-sm font-bold text-surface hover:bg-vermilion-hover"
            >
              <Ticket className="h-4 w-4" aria-hidden="true" />
              <span>Lihat E-Ticket Saya</span>
            </Link>
          </div>
        </section>
      )}

      {!isPending && !isPaid && (
        <section
          role="alert"
          aria-label="Status pesanan"
          className="rounded-lg border border-error-ink/30 bg-error-bg p-5 text-error-ink"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="font-display text-lg font-bold text-ink">
                  {isExpired
                    ? 'Waktu Reservasi Habis'
                    : order.status === 'CANCELLED'
                      ? 'Pesanan Dibatalkan'
                      : order.status === 'FAILED'
                        ? 'Pembayaran Gagal'
                        : `Status Pesanan: ${order.status}`}
                </h2>
                <p className="text-sm text-ink">
                  {isExpired
                    ? 'Batas waktu reservasi 10 menit telah berakhir dan kursi atau kuota dilepas kembali.'
                    : order.status === 'CANCELLED'
                      ? 'Pesanan ini telah dibatalkan dan tiket yang ditahan sudah dilepas kembali.'
                      : order.status === 'FAILED'
                        ? 'Pembayaran tidak berhasil diproses. Silakan buat reservasi baru.'
                        : order.status === 'LATE_PAYMENT_REVIEW'
                          ? 'Pembayaran diterima setelah batas waktu reservasi berakhir dan sedang ditinjau oleh organizer.'
                          : 'Pesanan ini telah diselesaikan secara offline oleh organizer.'}
                </p>
              </div>
            </div>
            <Link
              href={eventHref}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-md bg-ink px-5 text-sm font-semibold text-surface hover:bg-vermilion"
            >
              {order.event ? 'Pilih Tiket Lagi' : 'Kembali ke Katalog'}
            </Link>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.15fr_1fr] lg:items-start">
        <section
          aria-label="Rincian pesanan"
          className="rounded-lg border border-border bg-surface p-5 sm:p-6 space-y-5"
        >
          {order.event && (
            <div className="border-b border-border pb-4">
              <div className="font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
                Detail Event
              </div>
              <h2 className="mt-1 font-display text-xl font-bold text-ink">
                {order.event.title}
              </h2>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-ink-secondary">
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="h-4 w-4 shrink-0 text-ink" aria-hidden="true" />
                  <span>{formatDateTime(order.event.startAt)}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-4 w-4 shrink-0 text-ink" aria-hidden="true" />
                  <span>
                    {order.event.venueName}, {order.event.city}
                  </span>
                </span>
              </div>
            </div>
          )}

          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Daftar Tiket ({order.items.reduce((sum, item) => sum + item.quantity, 0)})
            </h2>
            <ul className="mt-3 divide-y divide-border border-t border-border">
              {order.items.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-3 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.seatLabel && (
                        <span className="rounded bg-vermilion px-1.5 py-0.5 font-mono text-xs font-bold tabular-nums text-surface">
                          {item.seatLabel}
                        </span>
                      )}
                      <span className="font-semibold text-ink">{item.tierName}</span>
                      {!item.seatLabel && (
                        <span className="font-mono text-xs tabular-nums text-ink-secondary">
                          ×{item.quantity}
                        </span>
                      )}
                    </div>
                    {item.section && (
                      <div className="mt-0.5 text-xs text-ink-secondary">
                        Seksi {item.section}
                      </div>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-ink">
                    {formatIdr(item.unitPriceIdr * item.quantity)}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="ticket-perforation" aria-hidden="true" />

          <dl className="space-y-2 text-sm">
            <div className="flex justify-between text-ink-secondary">
              <dt>Subtotal</dt>
              <dd className="font-mono tabular-nums text-ink">
                {formatIdr(order.subtotalIdr)}
              </dd>
            </div>
            <div className="flex justify-between text-ink-secondary">
              <dt>Biaya layanan (5%)</dt>
              <dd className="font-mono tabular-nums text-ink">
                {formatIdr(order.serviceFeeIdr)}
              </dd>
            </div>
            <div className="flex justify-between border-t border-border pt-3 text-base font-bold text-ink">
              <dt className="font-display">Total Pembayaran</dt>
              <dd className="font-mono tabular-nums">{formatIdr(order.totalIdr)}</dd>
            </div>
          </dl>
        </section>

        <section
          aria-label="Data kontak dan pembayaran"
          className="rounded-lg border-[1.5px] border-ink bg-surface p-5 sm:p-6"
        >
          <h2 className="font-display text-lg font-bold text-ink">
            Data Pemegang E-Ticket
          </h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Nama dan email ini akan dicetak pada e-ticket QR Anda.
          </p>

          {actionError && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-md border border-error-ink/30 bg-error-bg px-3.5 py-2.5 text-sm text-error-ink"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </div>
          )}

          <form onSubmit={handlePaySubmit} className="mt-4 space-y-4" noValidate>
            <div className="space-y-1.5">
              <label
                htmlFor="checkout-contact-name"
                className="block text-sm font-semibold text-ink"
              >
                Nama Lengkap
              </label>
              <input
                id="checkout-contact-name"
                name="contactName"
                type="text"
                autoComplete="name"
                required
                disabled={!isPending || submitting || cancelling}
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                placeholder="Nama lengkap pemegang tiket"
                className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink placeholder:text-ink-secondary/80 focus:border-ink disabled:bg-muted disabled:text-ink-secondary"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="checkout-contact-email"
                className="block text-sm font-semibold text-ink"
              >
                Email Penerima Tiket
              </label>
              <input
                id="checkout-contact-email"
                name="contactEmail"
                type="email"
                autoComplete="email"
                required
                disabled={!isPending || submitting || cancelling}
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="email@example.com"
                className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink placeholder:text-ink-secondary/80 focus:border-ink disabled:bg-muted disabled:text-ink-secondary"
              />
            </div>

            {isPending && (
              <div className="space-y-2.5 pt-2">
                <button
                  type="submit"
                  disabled={submitting || cancelling}
                  className="inline-flex min-h-[46px] w-full items-center justify-center rounded-md bg-vermilion px-4 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover disabled:bg-sold-bg disabled:text-sold-ink"
                >
                  {submitting ? 'Membuat sesi pembayaran...' : 'Bayar Sekarang'}
                </button>

                <button
                  type="button"
                  onClick={handleCancelOrder}
                  disabled={submitting || cancelling}
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-semibold text-ink transition-colors hover:border-ink hover:bg-muted disabled:opacity-60"
                >
                  {cancelling ? 'Membatalkan...' : 'Batalkan Pesanan'}
                </button>
              </div>
            )}
          </form>
        </section>
      </div>
    </div>
  );
}
