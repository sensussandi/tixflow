'use client';

import type { EventStatus, OrderStatus, TicketStatus } from '@/lib/types';

const EVENT_STATUS_META: Record<
  EventStatus,
  { label: string; className: string }
> = {
  DRAFT: {
    label: 'Draft',
    className: 'border-border bg-muted text-ink-secondary',
  },
  PUBLISHED: {
    label: 'Dipublikasikan',
    className: 'border-success-ink/30 bg-success-bg text-success-ink',
  },
  SOLD_OUT: {
    label: 'Habis Terjual',
    className: 'border-ink bg-ink text-surface',
  },
  ENDED: {
    label: 'Selesai',
    className: 'border-border bg-sold-bg text-sold-ink',
  },
};

const ORDER_STATUS_META: Record<
  OrderStatus,
  { label: string; className: string }
> = {
  PENDING: {
    label: 'Menunggu Bayar',
    className: 'border-held-border/40 bg-warn-bg text-warn-ink',
  },
  PAID: {
    label: 'Lunas',
    className: 'border-success-ink/30 bg-success-bg text-success-ink',
  },
  CANCELLED: {
    label: 'Dibatalkan',
    className: 'border-border bg-sold-bg text-sold-ink',
  },
  FAILED: {
    label: 'Gagal',
    className: 'border-error-ink/30 bg-error-bg text-error-ink',
  },
  EXPIRED: {
    label: 'Kedaluwarsa',
    className: 'border-error-ink/30 bg-error-bg text-error-ink',
  },
  LATE_PAYMENT_REVIEW: {
    label: 'Late Payment Review',
    className: 'border-warn-ink bg-warn-bg text-warn-ink',
  },
  RESOLVED_OFFLINE: {
    label: 'Selesai Offline',
    className: 'border-ink bg-muted text-ink',
  },
};

const TICKET_STATUS_META: Record<
  TicketStatus,
  { label: string; className: string }
> = {
  VALID: {
    label: 'Valid',
    className: 'border-success-ink/30 bg-success-bg text-success-ink',
  },
  CHECKED_IN: {
    label: 'Sudah Check-In',
    className: 'border-ink bg-ink text-surface',
  },
  CANCELLED: {
    label: 'Dibatalkan',
    className: 'border-error-ink/30 bg-error-bg text-error-ink',
  },
};

export function EventStatusBadge({ status }: { status: EventStatus }) {
  const meta = EVENT_STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const meta = ORDER_STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}

export function TicketStatusBadge({ status }: { status: TicketStatus }) {
  const meta = TICKET_STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}
