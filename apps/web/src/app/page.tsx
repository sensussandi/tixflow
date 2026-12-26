'use client';

import {
  AlertCircle,
  Calendar,
  MapPin,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { EventCategory } from '@tixflow/shared';
import { apiFetch } from '@/lib/api';
import {
  formatCategoryLabel,
  formatDateShort,
  formatDateTime,
  formatIdr,
} from '@/lib/format';
import type { EventSummary } from '@/lib/types';

type SortOption = 'date' | 'price' | 'popular';
type StatusOption = 'active' | 'ended';

const CATEGORY_OPTIONS: ReadonlyArray<{ value: EventCategory | ''; label: string }> = [
  { value: '', label: 'Semua' },
  { value: 'CONCERT', label: 'Konser' },
  { value: 'FESTIVAL', label: 'Festival' },
  { value: 'THEATER', label: 'Teater' },
  { value: 'SEMINAR', label: 'Seminar' },
];

function StatusBadge({ status }: { status: EventSummary['status'] }) {
  if (status === 'SOLD_OUT') {
    return (
      <span className="rounded border border-ink bg-ink px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-surface">
        Habis
      </span>
    );
  }
  if (status === 'ENDED') {
    return (
      <span className="rounded border border-border bg-sold-bg px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-sold-ink">
        Selesai
      </span>
    );
  }
  return null;
}

function FeaturedEventCard({ event }: { event: EventSummary }) {
  const isSoldOut = event.status === 'SOLD_OUT' || event.availableCapacity <= 0;

  return (
    <Link
      href={`/events/${event.slug}`}
      className="group grid grid-cols-1 overflow-hidden rounded-lg border-[1.5px] border-ink bg-surface transition-colors hover:border-vermilion md:grid-cols-[1.25fr_1fr]"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden bg-muted md:aspect-auto md:min-h-[300px]">
        <img
          src={event.bannerUrl}
          alt={event.title}
          width={1200}
          height={675}
          fetchPriority="high"
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        />
      </div>

      <div className="flex flex-col justify-between gap-5 p-5 sm:p-6">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-ink">
              {formatCategoryLabel(event.category)}
            </span>
            <StatusBadge status={event.status} />
          </div>

          <h2 className="font-display text-2xl font-bold leading-tight text-ink sm:text-3xl">
            {event.title}
          </h2>

          <p className="line-clamp-3 text-sm leading-relaxed text-ink-secondary">
            {event.description}
          </p>

          <dl className="space-y-1.5 pt-1 text-sm text-ink-secondary">
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 shrink-0 text-ink" aria-hidden="true" />
              <dt className="sr-only">Waktu</dt>
              <dd>{formatDateTime(event.startAt)}</dd>
            </div>
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 shrink-0 text-ink" aria-hidden="true" />
              <dt className="sr-only">Lokasi</dt>
              <dd>
                {event.venueName}, {event.city}
              </dd>
            </div>
          </dl>
        </div>

        <div className="space-y-4">
          <div className="ticket-perforation" aria-hidden="true" />
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="text-xs text-ink-secondary">Mulai dari</div>
              <div className="font-mono text-xl font-bold tabular-nums text-ink">
                {formatIdr(event.minPriceIdr)}
              </div>
              <div className="mt-0.5 font-mono text-xs tabular-nums text-ink-secondary">
                {isSoldOut
                  ? '0 tiket tersisa'
                  : `${event.availableCapacity} / ${event.totalCapacity} tersisa`}
              </div>
            </div>

            <span className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-5 text-sm font-bold text-surface transition-colors group-hover:bg-vermilion-hover">
              {isSoldOut ? 'Lihat Detail' : 'Pilih Tiket'}
            </span>
          </div>
        </div>
      </div>
    </Link>
  );
}

function EventCard({
  event,
  priority,
}: {
  event: EventSummary;
  priority: boolean;
}) {
  const isSoldOut = event.status === 'SOLD_OUT' || event.availableCapacity <= 0;
  const isEnded = event.status === 'ENDED';

  return (
    <Link
      href={`/events/${event.slug}`}
      className="group flex flex-col overflow-hidden rounded-lg border border-border bg-surface transition-colors hover:border-ink"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-border bg-muted">
        <img
          src={event.bannerUrl}
          alt={event.title}
          width={1200}
          height={675}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : undefined}
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        />
      </div>

      <div className="flex flex-1 flex-col justify-between gap-4 p-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-ink">
              {formatCategoryLabel(event.category)}
            </span>
            <StatusBadge status={event.status} />
          </div>

          <h2 className="font-display text-lg font-bold leading-snug text-ink group-hover:text-vermilion">
            {event.title}
          </h2>

          <div className="space-y-1 text-xs text-ink-secondary">
            <div className="flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{formatDateShort(event.startAt)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {event.venueName}, {event.city}
              </span>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="ticket-perforation" aria-hidden="true" />
          <div className="flex items-end justify-between gap-2">
            <div>
              <div className="text-[11px] text-ink-secondary">Mulai dari</div>
              <div className="font-mono text-base font-bold tabular-nums text-ink">
                {formatIdr(event.minPriceIdr)}
              </div>
            </div>
            <span className="font-mono text-xs tabular-nums text-ink-secondary">
              {isEnded
                ? 'Arsip'
                : isSoldOut
                  ? 'Habis'
                  : `${event.availableCapacity} tersisa`}
            </span>
          </div>
        </div>
      </div>
    </Link>
  );
}

const VALID_CATEGORIES = new Set<EventCategory>([
  'CONCERT',
  'FESTIVAL',
  'THEATER',
  'SEMINAR',
]);
const VALID_SORTS = new Set<SortOption>(['date', 'price', 'popular']);

function CatalogContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const urlQuery = searchParams.get('q') ?? '';
  const rawCategory = searchParams.get('category') as EventCategory | null;
  const category: EventCategory | '' =
    rawCategory && VALID_CATEGORIES.has(rawCategory) ? rawCategory : '';
  const rawSort = searchParams.get('sort') as SortOption | null;
  const sort: SortOption = rawSort && VALID_SORTS.has(rawSort) ? rawSort : 'date';
  const status: StatusOption =
    searchParams.get('status') === 'ended' ? 'ended' : 'active';
  const fromDate = searchParams.get('from') ?? '';
  const toDate = searchParams.get('to') ?? '';

  const [searchInput, setSearchInput] = useState(urlQuery);
  const prevUrlQueryRef = useRef(urlQuery);

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const searchParamsString = searchParams.toString();

  const updateUrlParams = useCallback(
    (patch: {
      q?: string;
      category?: EventCategory | '';
      sort?: SortOption;
      status?: StatusOption;
      from?: string;
      to?: string;
    }) => {
      const params = new URLSearchParams(searchParamsString);
      if (patch.q !== undefined) {
        if (patch.q) params.set('q', patch.q);
        else params.delete('q');
      }
      if (patch.category !== undefined) {
        if (patch.category) params.set('category', patch.category);
        else params.delete('category');
      }
      if (patch.sort !== undefined) {
        if (patch.sort !== 'date') params.set('sort', patch.sort);
        else params.delete('sort');
      }
      if (patch.status !== undefined) {
        if (patch.status === 'ended') params.set('status', 'ended');
        else params.delete('status');
      }
      if (patch.from !== undefined) {
        if (patch.from) params.set('from', patch.from);
        else params.delete('from');
      }
      if (patch.to !== undefined) {
        if (patch.to) params.set('to', patch.to);
        else params.delete('to');
      }

      const qs = params.toString();
      router.replace(qs ? `/?${qs}` : '/', { scroll: false });
    },
    [router, searchParamsString],
  );

  // Sync the controlled search input whenever the URL query changes externally
  // (e.g., clicking "Event" in the navbar or navigating Back/Forward).
  useEffect(() => {
    if (prevUrlQueryRef.current !== urlQuery) {
      prevUrlQueryRef.current = urlQuery;
      setSearchInput(urlQuery);
    }
  }, [urlQuery]);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === urlQuery) {
      return;
    }
    const timer = setTimeout(() => {
      if (prevUrlQueryRef.current === urlQuery) {
        prevUrlQueryRef.current = trimmed;
        updateUrlParams({ q: trimmed });
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, urlQuery, updateUrlParams]);

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    setError(null);

    const apiParams = new URLSearchParams();
    if (urlQuery) apiParams.set('q', urlQuery);
    if (category) apiParams.set('category', category);
    apiParams.set('sort', sort);
    apiParams.set('status', status);
    if (fromDate) apiParams.set('from', `${fromDate}T00:00:00+07:00`);
    if (toDate) apiParams.set('to', `${toDate}T23:59:59+07:00`);

    try {
      const data = await apiFetch<{ events: EventSummary[] }>(
        `/api/events?${apiParams.toString()}`,
      );
      setEvents(data.events);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal memuat daftar event. Pastikan server API aktif.',
      );
    } finally {
      setLoading(false);
    }
  }, [urlQuery, category, sort, status, fromDate, toDate]);

  useEffect(() => {
    void fetchEvents();
  }, [fetchEvents]);

  const hasActiveFilters = Boolean(
    urlQuery || category || fromDate || toDate || status === 'ended',
  );

  const resetFilters = () => {
    prevUrlQueryRef.current = '';
    setSearchInput('');
    router.replace('/', { scroll: false });
  };

  const handleClearSearch = () => {
    prevUrlQueryRef.current = '';
    setSearchInput('');
    if (urlQuery) {
      updateUrlParams({ q: '' });
    }
  };

  const showFeatured =
    events.length >= 2 &&
    status === 'active' &&
    !urlQuery &&
    !category &&
    !fromDate &&
    !toDate;
  const featuredEvent = showFeatured ? events[0] : null;
  const gridEvents = showFeatured ? events.slice(1) : events;

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-2 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            Jadwal Event
          </h1>
          <p className="mt-1 text-sm text-ink-secondary sm:text-base">
            Pilih konser, teater, festival, atau seminar. Status kursi dan kuota langsung dari sistem.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Status jadwal event"
          className="inline-flex self-start rounded-md border border-border bg-muted p-0.5 sm:self-end"
        >
          <button
            type="button"
            role="tab"
            aria-selected={status === 'active'}
            onClick={() => updateUrlParams({ status: 'active' })}
            className={`min-h-[40px] rounded px-3.5 text-sm font-semibold transition-colors ${
              status === 'active'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            Mendatang
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={status === 'ended'}
            onClick={() => updateUrlParams({ status: 'ended' })}
            className={`min-h-[40px] rounded px-3.5 text-sm font-semibold transition-colors ${
              status === 'ended'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            Selesai
          </button>
        </div>
      </section>

      <section
        aria-label="Pencarian dan filter event"
        className="rounded-lg border border-border bg-surface p-4"
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_170px_170px_180px]">
          <div className="relative">
            <label htmlFor="event-search" className="sr-only">
              Cari event, lokasi, atau kota
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary"
              aria-hidden="true"
            />
            <input
              id="event-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Cari judul event, venue, atau kota..."
              className="min-h-[44px] w-full rounded-md border border-border bg-canvas pl-9 pr-9 text-sm text-ink placeholder:text-ink-secondary/80 focus:border-ink"
            />
            {searchInput && (
              <button
                type="button"
                onClick={handleClearSearch}
                aria-label="Hapus kata kunci pencarian"
                className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-ink-secondary hover:bg-muted hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div>
            <label htmlFor="filter-from" className="sr-only">
              Tanggal mulai dari
            </label>
            <input
              id="filter-from"
              type="date"
              value={fromDate}
              onChange={(e) => updateUrlParams({ from: e.target.value })}
              aria-label="Dari tanggal"
              className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink focus:border-ink"
            />
          </div>

          <div>
            <label htmlFor="filter-to" className="sr-only">
              Tanggal sampai
            </label>
            <input
              id="filter-to"
              type="date"
              value={toDate}
              onChange={(e) => updateUrlParams({ to: e.target.value })}
              aria-label="Sampai tanggal"
              className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink focus:border-ink"
            />
          </div>

          <div>
            <label htmlFor="filter-sort" className="sr-only">
              Urutkan event
            </label>
            <select
              id="filter-sort"
              value={sort}
              onChange={(e) => updateUrlParams({ sort: e.target.value as SortOption })}
              className="min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm font-medium text-ink focus:border-ink"
            >
              <option value="date">Urutkan: Terdekat</option>
              <option value="price">Urutkan: Harga Terendah</option>
              <option value="popular">Urutkan: Terpopuler</option>
            </select>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label="Filter kategori"
            className="flex flex-wrap items-center gap-2"
          >
            {CATEGORY_OPTIONS.map((option) => {
              const active = category === option.value;
              return (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => updateUrlParams({ category: option.value })}
                  className={`inline-flex min-h-[40px] items-center rounded-md border px-3 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-ink bg-ink text-surface'
                      : 'border-border bg-surface text-ink-secondary hover:border-ink hover:text-ink'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border border-border bg-muted px-3 text-xs font-semibold text-ink hover:border-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reset Filter</span>
            </button>
          )}
        </div>
      </section>

      {loading ? (
        <div
          aria-label="Memuat daftar event"
          className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
        >
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="overflow-hidden rounded-lg border border-border bg-surface"
            >
              <div className="aspect-[16/9] w-full bg-muted" />
              <div className="space-y-3 p-4">
                <div className="h-4 w-20 rounded bg-muted" />
                <div className="h-6 w-3/4 rounded bg-muted" />
                <div className="h-4 w-1/2 rounded bg-muted" />
              </div>
            </div>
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
                  Gagal memuat daftar event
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
        <div className="rounded-lg border border-dashed border-ink/30 bg-surface p-8 text-center">
          <h2 className="font-display text-lg font-bold text-ink">
            {hasActiveFilters
              ? 'Tidak ada event yang cocok dengan filter ini'
              : status === 'ended'
                ? 'Belum ada arsip event yang selesai'
                : 'Belum ada event yang dipublikasikan'}
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-ink-secondary">
            {hasActiveFilters
              ? 'Coba ubah kata kunci, rentang tanggal, atau kategori untuk melihat event lain.'
              : 'Event baru akan muncul di sini setelah dipublikasikan oleh organizer.'}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-md bg-ink px-5 text-sm font-semibold text-surface hover:bg-vermilion"
            >
              Reset Filter
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {featuredEvent && <FeaturedEventCard event={featuredEvent} />}

          {gridEvents.length > 0 && (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {gridEvents.map((event, idx) => (
                <EventCard
                  key={event.id}
                  event={event}
                  priority={!featuredEvent && idx === 0}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <div className="h-12 w-56 rounded bg-muted" />
          <div className="h-24 w-full rounded-lg border border-border bg-surface" />
        </div>
      }
    >
      <CatalogContent />
    </Suspense>
  );
}
