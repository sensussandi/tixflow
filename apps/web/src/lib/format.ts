import { SERVICE_FEE_RATE, type EventCategory } from '@tixflow/shared';

const idrNumberFormatter = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
});

const dateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Jakarta',
});

const dateShortFormatter = new Intl.DateTimeFormat('id-ID', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Jakarta',
});

const CATEGORY_LABELS: Record<EventCategory, string> = {
  CONCERT: 'Konser',
  FESTIVAL: 'Festival',
  THEATER: 'Teater',
  SEMINAR: 'Seminar',
};

export function formatIdr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `Rp ${idrNumberFormatter.format(safe)}`;
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${dateTimeFormatter.format(date)} WIB`;
}

export function formatDateShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return dateShortFormatter.format(date);
}

export function formatSeatCode(rowLabel: string, seatNumber: number): string {
  return `${rowLabel}-${String(seatNumber).padStart(2, '0')}`;
}

export function formatCategoryLabel(category: EventCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function calculateServiceFee(subtotalIdr: number): number {
  return Math.round(subtotalIdr * SERVICE_FEE_RATE);
}
