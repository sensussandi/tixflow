'use client';

import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { OrganizerGuard } from '@/components/organizer-guard';
import { QrScanner } from '@/components/qr-scanner';
import { apiFetch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import type {
  CheckInVerifyResponse,
  OrganizerEventDetailResponse,
} from '@/lib/types';

interface CheckInLogItem {
  id: number;
  recordedAt: string;
  result: CheckInVerifyResponse;
}

function GateCheckInContent({ eventId }: { eventId: string }) {
  const [eventInfo, setEventInfo] = useState<
    OrganizerEventDetailResponse['event'] | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sessionLogs, setSessionLogs] = useState<CheckInLogItem[]>([]);

  const loadEvent = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<OrganizerEventDetailResponse>(
        `/api/organizer/events/${encodeURIComponent(eventId)}`,
      );
      setEventInfo(data.event);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memuat informasi event.',
      );
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void loadEvent();
  }, [loadEvent]);

  const handleCheckedIn = useCallback((result: CheckInVerifyResponse) => {
    setSessionLogs((prev) => [
      {
        id: Date.now() + Math.floor(Math.random() * 1000),
        recordedAt: new Date().toISOString(),
        result,
      },
      ...prev.slice(0, 49),
    ]);

    if (result.status === 'SUCCESS') {
      setEventInfo((prev) =>
        prev ? { ...prev, checkedInCount: prev.checkedInCount + 1 } : prev,
      );
    }
  }, []);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4" aria-label="Memuat pemindai gerbang">
        <div className="h-8 w-52 rounded bg-muted" />
        <div className="h-72 rounded-lg border border-border bg-surface" />
      </div>
    );
  }

  if (error || !eventInfo) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Link
          href={`/organizer/events/${encodeURIComponent(eventId)}`}
          className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Detail Event</span>
        </Link>
        <div
          role="alert"
          className="rounded-lg border border-error-ink/30 bg-error-bg p-6 text-error-ink"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <h1 className="font-display text-lg font-bold text-ink">
                  Gagal membuka QR Gate Scanner
                </h1>
                <p className="text-sm">{error ?? 'Event tidak ditemukan.'}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadEvent()}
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

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-3 border-b border-border pb-4">
        <Link
          href={`/organizer/events/${eventInfo.id}`}
          className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Detail Event</span>
        </Link>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              QR Gate Scanner
            </h1>
            <p className="mt-1 text-sm text-ink-secondary">
              {eventInfo.title} · {eventInfo.venueName}, {eventInfo.city}
            </p>
          </div>

          <div className="rounded-md border border-border bg-surface px-3.5 py-2 text-left sm:text-right">
            <div className="text-[11px] font-semibold uppercase text-ink-secondary">
              Progres Masuk
            </div>
            <div className="font-mono text-lg font-bold tabular-nums text-ink">
              {eventInfo.checkedInCount} / {eventInfo.soldCount}
            </div>
          </div>
        </div>
      </div>

      <QrScanner eventId={eventInfo.id} onCheckedIn={handleCheckedIn} />

      <section
        aria-label="Log pemindaian sesi ini"
        className="rounded-lg border border-border bg-surface p-4 sm:p-5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-ink">
            Riwayat Scan Sesi Ini ({sessionLogs.length})
          </h2>
          {sessionLogs.length > 0 && (
            <button
              type="button"
              onClick={() => setSessionLogs([])}
              className="min-h-[36px] rounded px-2.5 text-xs font-medium text-ink-secondary hover:bg-muted hover:text-ink"
            >
              Bersihkan Log
            </button>
          )}
        </div>

        {sessionLogs.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-ink-secondary">
            Belum ada tiket yang dipindai pada sesi ini. Mulai kamera atau masukkan kode tiket manual di atas.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {sessionLogs.map((entry) => {
              const res = entry.result;
              return (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-2.5">
                    {res.status === 'SUCCESS' ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-success-ink"
                        aria-hidden="true"
                      />
                    ) : res.status === 'ALREADY_USED' ? (
                      <AlertTriangle
                        className="mt-0.5 h-4 w-4 shrink-0 text-warn-ink"
                        aria-hidden="true"
                      />
                    ) : (
                      <XCircle
                        className="mt-0.5 h-4 w-4 shrink-0 text-error-ink"
                        aria-hidden="true"
                      />
                    )}

                    <div className="space-y-0.5 text-xs">
                      {res.status === 'INVALID' ? (
                        <div className="font-semibold text-error-ink">
                          INVALID: {res.message}
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold tabular-nums text-ink">
                              {res.ticket.ticketCode}
                            </span>
                            <span
                              className={`font-semibold ${
                                res.status === 'SUCCESS'
                                  ? 'text-success-ink'
                                  : res.status === 'ALREADY_USED'
                                    ? 'text-warn-ink'
                                    : 'text-error-ink'
                              }`}
                            >
                              {res.status === 'SUCCESS'
                                ? 'Berhasil'
                                : res.status === 'ALREADY_USED'
                                  ? 'Sudah Digunakan'
                                  : 'Dibatalkan'}
                            </span>
                          </div>
                          <div className="text-ink-secondary">
                            {res.ticket.ownerName} · {res.ticket.tierName}
                            {res.ticket.seatLabel
                              ? ` · Kursi ${res.ticket.seatLabel}`
                              : ''}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  <span className="font-mono text-[11px] tabular-nums text-ink-secondary">
                    {formatDateTime(entry.recordedAt)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function GateCheckInPage() {
  const params = useParams<{ id: string }>();
  const eventId = typeof params?.id === 'string' ? params.id : undefined;

  return (
    <OrganizerGuard>
      {eventId ? (
        <GateCheckInContent eventId={eventId} />
      ) : (
        <div className="text-sm text-ink-secondary">ID event tidak valid.</div>
      )}
    </OrganizerGuard>
  );
}
