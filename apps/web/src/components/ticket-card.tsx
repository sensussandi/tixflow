'use client';

import { Calendar, CheckCircle2, MapPin, Printer, Ticket, XCircle } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { formatDateTime } from '@/lib/format';
import type { UserTicketItem } from '@/lib/types';

export interface TicketCardProps {
  ticket: UserTicketItem;
  onPrint?: (ticket: UserTicketItem) => void;
}

const STATUS_META: Record<
  UserTicketItem['status'],
  { label: string; className: string }
> = {
  VALID: {
    label: 'VALID',
    className: 'border-success-ink/30 bg-success-bg text-success-ink',
  },
  CHECKED_IN: {
    label: 'CHECKED_IN',
    className: 'border-held-border/40 bg-warn-bg text-warn-ink',
  },
  CANCELLED: {
    label: 'CANCELLED',
    className: 'border-error-ink/30 bg-error-bg text-error-ink',
  },
};

export function TicketCard({ ticket, onPrint }: TicketCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setQrError(false);

    void QRCode.toDataURL(ticket.qrPayload, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#141413',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (!cancelled) {
          setQrDataUrl(url);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [ticket.qrPayload]);

  const statusMeta = STATUS_META[ticket.status];
  const isCancelled = ticket.status === 'CANCELLED';

  const handlePrint = () => {
    if (onPrint) {
      onPrint(ticket);
      return;
    }
    window.print();
  };

  return (
    <article
      aria-label={`E-Ticket ${ticket.ticketCode}`}
      className="ticket-card-printable relative flex flex-col overflow-hidden rounded-lg border-[1.5px] border-ink bg-surface md:flex-row"
    >
      <div className="flex flex-1 flex-col justify-between gap-4 p-5 sm:p-6">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs font-semibold tabular-nums text-ink-secondary">
              Order {ticket.orderCode}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-0.5 font-mono text-[11px] font-bold uppercase tracking-wide ${statusMeta.className}`}
            >
              {ticket.status === 'VALID' && (
                <Ticket className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {ticket.status === 'CHECKED_IN' && (
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {ticket.status === 'CANCELLED' && (
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{statusMeta.label}</span>
            </span>
          </div>

          <div>
            <h3 className="font-display text-xl font-bold leading-snug text-ink">
              {ticket.event.title}
            </h3>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-4 w-4 shrink-0 text-ink" aria-hidden="true" />
                <span>{formatDateTime(ticket.event.startAt)}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="h-4 w-4 shrink-0 text-ink" aria-hidden="true" />
                <span>
                  {ticket.event.venueName}, {ticket.event.city}
                </span>
              </span>
            </div>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-3 border-t border-border pt-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
              Kategori
            </dt>
            <dd className="mt-0.5 font-semibold text-ink">{ticket.tier.name}</dd>
          </div>

          <div>
            <dt className="font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
              Kursi / Akses
            </dt>
            <dd className="mt-0.5">
              {ticket.seatLabel ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="rounded bg-vermilion px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-surface">
                    {ticket.seatLabel}
                  </span>
                  {ticket.seat?.section && (
                    <span className="text-xs text-ink-secondary">
                      ({ticket.seat.section})
                    </span>
                  )}
                </span>
              ) : (
                <span className="font-medium text-ink">Area Kuota / Standing</span>
              )}
            </dd>
          </div>

          <div>
            <dt className="font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
              Pemegang Tiket
            </dt>
            <dd className="mt-0.5 min-w-0">
              <div className="truncate font-semibold text-ink">{ticket.ownerName}</div>
              <div className="truncate text-xs text-ink-secondary">{ticket.ownerEmail}</div>
            </dd>
          </div>
        </dl>

        {(ticket.checkedInAt || ticket.cancelledAt) && (
          <div className="rounded border border-border bg-muted px-3 py-2 font-mono text-xs text-ink-secondary">
            {ticket.checkedInAt && (
              <span>Check-in tercatat: {formatDateTime(ticket.checkedInAt)}</span>
            )}
            {ticket.cancelledAt && (
              <span>Dibatalkan pada: {formatDateTime(ticket.cancelledAt)}</span>
            )}
          </div>
        )}
      </div>

      {/* Physical ticket-stub perforation seam */}
      <div
        aria-hidden="true"
        className="relative flex items-center justify-center md:w-0 md:flex-col"
      >
        <div className="ticket-perforation w-full md:hidden" />
        <div className="hidden h-full border-l-[1.5px] border-dashed border-[#D4D1C8] md:block" />
        <span className="ticket-stub-notch absolute -left-3 top-1/2 hidden h-6 w-6 -translate-y-1/2 rounded-full border-[1.5px] border-ink bg-canvas md:hidden" />
      </div>

      <div className="flex flex-col items-center justify-between gap-3 bg-muted/60 p-5 sm:p-6 md:w-64 md:shrink-0">
        <div className="flex flex-col items-center gap-2.5 text-center">
          <div
            className={`relative rounded-md border border-border bg-white p-2.5 ${
              isCancelled ? 'opacity-50' : ''
            }`}
          >
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR Code tiket ${ticket.ticketCode}`}
                width={168}
                height={168}
                className="block h-[168px] w-[168px]"
              />
            ) : qrError ? (
              <div className="flex h-[168px] w-[168px] items-center justify-center p-2 text-center font-mono text-xs text-ink-secondary">
                QR gagal dibuat. Gunakan kode di bawah.
              </div>
            ) : (
              <div
                aria-hidden="true"
                className="h-[168px] w-[168px] rounded bg-muted"
              />
            )}
          </div>

          <div>
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">
              Kode Tiket
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold tracking-wider tabular-nums text-ink">
              {ticket.ticketCode}
            </div>
          </div>

          {isCancelled && (
            <p className="text-xs font-semibold text-error-ink">
              Tiket dibatalkan dan tidak berlaku di gerbang.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={handlePrint}
          className="no-print print:hidden inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-md border border-ink bg-surface px-3 text-xs font-semibold text-ink transition-colors hover:bg-ink hover:text-surface"
        >
          <Printer className="h-4 w-4" aria-hidden="true" />
          <span>Cetak Tiket</span>
        </button>
      </div>
    </article>
  );
}
