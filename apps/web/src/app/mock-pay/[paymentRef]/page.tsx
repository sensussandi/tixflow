'use client';

import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  RefreshCw,
  Ticket,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { CountdownTimer } from '@/components/countdown-timer';
import { ApiError, apiFetch } from '@/lib/api';
import { formatDateTime, formatIdr } from '@/lib/format';
import type {
  OrderDetail,
  SimulatorAction,
  SimulatorSession,
  SimulatorTriggerResponse,
} from '@/lib/types';

interface WebhookLogEntry {
  id: number;
  action: SimulatorAction;
  httpStatus: number;
  webhookStatus: string;
  idempotent: boolean;
  providerEventId: string | null;
  previousOrderStatus: string;
  nextOrderStatus: string | null;
  errorMessage?: string;
}

const ORDER_STATUS_STYLES: Record<string, string> = {
  PENDING: 'border-held-border/40 bg-warn-bg text-warn-ink',
  PAID: 'border-success-ink/30 bg-success-bg text-success-ink',
  FAILED: 'border-error-ink/30 bg-error-bg text-error-ink',
  EXPIRED: 'border-error-ink/30 bg-error-bg text-error-ink',
  CANCELLED: 'border-border bg-sold-bg text-sold-ink',
  LATE_PAYMENT_REVIEW: 'border-held-border/40 bg-warn-bg text-warn-ink',
  RESOLVED_OFFLINE: 'border-ink bg-muted text-ink',
};

export default function MockPayPage() {
  const params = useParams<{ paymentRef: string }>();
  const paymentRef = Array.isArray(params?.paymentRef)
    ? params.paymentRef[0]
    : params?.paymentRef;
  const { user, loading: authLoading } = useAuth();

  const [session, setSession] = useState<SimulatorSession | null>(null);
  const [serverTime, setServerTime] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{
    status?: number;
    message: string;
  } | null>(null);

  const [triggeringAction, setTriggeringAction] =
    useState<SimulatorAction | null>(null);
  const [logs, setLogs] = useState<WebhookLogEntry[]>([]);

  const loadSession = useCallback(async () => {
    if (!paymentRef) {
      return;
    }
    try {
      const data = await apiFetch<SimulatorSession>(
        `/api/simulator/sessions/${encodeURIComponent(paymentRef)}`,
      );
      let nextSession = data;
      let nextServerTime: string | null = null;

      try {
        const orderDetail = await apiFetch<OrderDetail>(
          `/api/orders/${encodeURIComponent(data.orderId)}`,
        );
        nextServerTime = orderDetail.serverTime;
        nextSession = { ...data, status: orderDetail.status };
      } catch {
        nextServerTime = null;
      }

      setSession(nextSession);
      setServerTime(nextServerTime);
      setLoadError(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setLoadError({ status: err.status, message: err.message });
      } else {
        setLoadError({
          message:
            err instanceof Error
              ? err.message
              : 'Gagal memuat sesi Payment Simulator.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [paymentRef]);

  useEffect(() => {
    if (authLoading) {
      return;
    }
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void loadSession();
  }, [authLoading, user, loadSession]);

  const handleTrigger = async (action: SimulatorAction) => {
    if (!session || !paymentRef) {
      return;
    }

    setTriggeringAction(action);
    const previousStatus = session.status;

    try {
      const payload: {
        paymentRef: string;
        action: SimulatorAction;
        providerEventId?: string;
      } = {
        paymentRef,
        action,
      };
      if (action === 'duplicate' && session.lastProviderEventId) {
        payload.providerEventId = session.lastProviderEventId;
      }

      const res = await apiFetch<SimulatorTriggerResponse>(
        '/api/simulator/trigger',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );

      setLogs((prev) => [
        {
          id: Date.now() + prev.length,
          action,
          httpStatus: 200,
          webhookStatus: res.webhookStatus,
          idempotent: res.idempotent,
          providerEventId: res.providerEventId,
          previousOrderStatus: previousStatus,
          nextOrderStatus: res.orderStatus,
        },
        ...prev,
      ]);

      setSession((prev) =>
        prev
          ? {
              ...prev,
              status: res.orderStatus ?? prev.status,
              lastProviderEventId: res.providerEventId,
            }
          : prev,
      );
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 500;
      const message =
        err instanceof Error ? err.message : 'Gagal memicu webhook simulator.';
      setLogs((prev) => [
        {
          id: Date.now() + prev.length,
          action,
          httpStatus: status,
          webhookStatus: err instanceof ApiError ? err.code : 'ERROR',
          idempotent: false,
          providerEventId: session.lastProviderEventId,
          previousOrderStatus: previousStatus,
          nextOrderStatus: previousStatus,
          errorMessage: message,
        },
        ...prev,
      ]);
    } finally {
      setTriggeringAction(null);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="space-y-6" aria-label="Memuat Payment Simulator">
        <div className="h-5 w-44 rounded bg-muted" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.1fr]">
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
            Masuk untuk Mengakses Payment Simulator
          </h1>
          <p className="text-sm text-ink-secondary">
            Sesi pembayaran hanya dapat dijalankan oleh pembeli pemilik pesanan.
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-1">
            <Link
              href={`/login?next=${encodeURIComponent(`/mock-pay/${paymentRef ?? ''}`)}`}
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

  if (loadError || !session) {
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
                  ? 'Sesi pembayaran tidak ditemukan'
                  : loadError?.status === 403
                    ? 'Akses ditolak'
                    : 'Gagal memuat simulator'}
              </h1>
              <p className="text-sm">
                {loadError?.status === 404
                  ? 'Referensi pembayaran tidak ditemukan atau mode simulator tidak aktif.'
                  : loadError?.status === 403
                    ? 'Sesi pembayaran ini dimiliki oleh akun pembeli lain.'
                    : loadError?.message ?? 'Terjadi kesalahan saat membuka simulator.'}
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
                      void loadSession();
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

  const statusBadgeClass =
    ORDER_STATUS_STYLES[session.status] ?? 'border-border bg-muted text-ink';
  const canDuplicate = Boolean(session.lastProviderEventId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={`/checkout/${encodeURIComponent(session.orderId)}`}
          className="inline-flex min-h-[40px] items-center gap-2 text-sm font-semibold text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Detail Checkout</span>
        </Link>

        <span className="rounded border border-border bg-surface px-2.5 py-1 font-mono text-xs font-semibold text-ink">
          Ref: {session.paymentRef ?? paymentRef}
        </span>
      </div>

      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
          Payment Simulator
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Kirim webhook bertanda tangan HMAC secara lokal untuk menguji transisi status pesanan dan idempotency.
        </p>
      </div>

      {session.status === 'PAID' && (
        <section
          aria-label="Pembayaran terkonfirmasi"
          className="rounded-lg border-[1.5px] border-success-ink bg-success-bg p-5 text-success-ink"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="font-display text-lg font-bold text-ink">
                  Pesanan Lunas & E-Ticket Diterbitkan
                </h2>
                <p className="text-sm text-ink">
                  Order {session.orderCode} berstatus PAID. Anda bisa langsung melihat dan mencetak QR e-ticket.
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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.15fr] lg:items-start">
        <section
          aria-label="Ringkasan sesi pembayaran"
          className="rounded-lg border border-border bg-surface p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">
              Ringkasan Pesanan
            </h2>
            <span
              className={`rounded border px-2.5 py-0.5 font-mono text-xs font-bold uppercase ${statusBadgeClass}`}
            >
              {session.status}
            </span>
          </div>

          <dl className="space-y-3 border-t border-border pt-4 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-ink-secondary">Kode Pesanan</dt>
              <dd className="font-mono font-bold tabular-nums text-ink">
                {session.orderCode}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-ink-secondary">Total Tagihan</dt>
              <dd className="font-mono text-base font-bold tabular-nums text-ink">
                {formatIdr(session.totalIdr)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-ink-secondary">Pemegang Tiket</dt>
              <dd className="text-right text-ink">
                <div className="font-semibold">{session.contactName}</div>
                <div className="text-xs text-ink-secondary">{session.contactEmail}</div>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-ink-secondary">Batas Waktu</dt>
              <dd className="text-right font-mono text-xs tabular-nums text-ink">
                {session.status === 'PENDING' && serverTime ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-vermilion" aria-hidden="true" />
                    <CountdownTimer
                      expiresAt={session.expiresAt}
                      serverTime={serverTime}
                      onExpire={() => void loadSession()}
                    />
                  </span>
                ) : (
                  formatDateTime(session.expiresAt)
                )}
              </dd>
            </div>
            {session.lastProviderEventId && (
              <div className="flex justify-between gap-3">
                <dt className="text-ink-secondary">Event Terakhir</dt>
                <dd className="max-w-[200px] truncate font-mono text-xs text-ink">
                  {session.lastProviderEventId}
                </dd>
              </div>
            )}
          </dl>

          <div className="ticket-perforation" aria-hidden="true" />

          <div className="space-y-3">
            <div>
              <h3 className="font-display text-sm font-bold text-ink">
                Kirim Simulasi Webhook
              </h3>
              <p className="mt-0.5 text-xs text-ink-secondary">
                Pilih skenario hasil pembayaran untuk mengirim webhook ke backend.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => void handleTrigger('success')}
                disabled={triggeringAction !== null}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-3.5 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover disabled:bg-sold-bg disabled:text-sold-ink"
              >
                {triggeringAction === 'success' ? 'Mengirim...' : 'Simulate Success'}
              </button>

              <button
                type="button"
                onClick={() => void handleTrigger('failed')}
                disabled={triggeringAction !== null}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-error-ink bg-surface px-3.5 text-sm font-semibold text-error-ink transition-colors hover:bg-error-bg disabled:opacity-60"
              >
                {triggeringAction === 'failed' ? 'Mengirim...' : 'Simulate Failed'}
              </button>

              <button
                type="button"
                onClick={() => void handleTrigger('expired')}
                disabled={triggeringAction !== null}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-held-border bg-warn-bg px-3.5 text-sm font-semibold text-warn-ink transition-colors hover:bg-held-bg disabled:opacity-60"
              >
                {triggeringAction === 'expired' ? 'Mengirim...' : 'Simulate Expired'}
              </button>

              <button
                type="button"
                onClick={() => void handleTrigger('duplicate')}
                disabled={triggeringAction !== null || !canDuplicate}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-ink bg-surface px-3.5 text-sm font-semibold text-ink transition-colors hover:bg-muted disabled:border-border disabled:bg-muted disabled:text-ink-secondary disabled:opacity-60"
              >
                {triggeringAction === 'duplicate'
                  ? 'Mengirim...'
                  : 'Trigger Duplicate Webhook'}
              </button>
            </div>

            {!canDuplicate && (
              <p className="text-xs text-ink-secondary">
                Jalankan salah satu simulasi (Success, Failed, atau Expired) terlebih dahulu untuk mengaktifkan uji replay duplikat.
              </p>
            )}
          </div>
        </section>

        <section
          aria-label="Log respons webhook"
          className="rounded-lg border-[1.5px] border-ink bg-surface p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">
              Log Respons Webhook
            </h2>
            <span className="font-mono text-xs tabular-nums text-ink-secondary">
              {logs.length} event
            </span>
          </div>

          {logs.length === 0 ? (
            <div className="rounded-md border border-dashed border-border bg-canvas p-5 text-sm text-ink-secondary">
              Belum ada webhook dikirim pada sesi ini. Tekan salah satu tombol simulasi di sebelah kiri untuk melihat status HTTP, badge idempotent, dan transisi status order.
            </div>
          ) : (
            <ol className="space-y-3" aria-live="polite">
              {logs.map((entry) => (
                <li
                  key={entry.id}
                  className="rounded-md border border-border bg-canvas p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-ink bg-ink px-2 py-0.5 font-mono text-[11px] font-bold text-surface">
                        HTTP {entry.httpStatus}
                      </span>
                      <span className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px] font-semibold text-ink">
                        {entry.webhookStatus}
                      </span>
                    </div>

                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${
                        entry.idempotent
                          ? 'border-held-border/40 bg-warn-bg text-warn-ink'
                          : 'border-success-ink/30 bg-success-bg text-success-ink'
                      }`}
                    >
                      idempotent: {entry.idempotent ? 'true' : 'false'}
                    </span>
                  </div>

                  {entry.errorMessage ? (
                    <p className="text-xs text-error-ink">{entry.errorMessage}</p>
                  ) : (
                    <dl className="grid grid-cols-1 gap-1.5 font-mono text-xs sm:grid-cols-2">
                      <div>
                        <dt className="text-ink-secondary">Transisi Status</dt>
                        <dd className="font-bold text-ink">
                          {entry.previousOrderStatus} -&gt; {entry.nextOrderStatus ?? '-'}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-ink-secondary">providerEventId</dt>
                        <dd className="truncate font-semibold text-ink">
                          {entry.providerEventId ?? '-'}
                        </dd>
                      </div>
                    </dl>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
