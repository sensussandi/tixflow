'use client';

import { AlertCircle, ArrowLeft, Check } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  BANNER_PRESETS,
  VENUE_PRESETS,
  type EventCategory,
  type TierType,
  type VenuePresetKey,
} from '@tixflow/shared';
import { OrganizerGuard } from '@/components/organizer-guard';
import { ApiError, apiFetch } from '@/lib/api';
import { formatIdr } from '@/lib/format';
import type { EventSummary } from '@/lib/types';

interface ZoneFormState {
  zoneKey: string;
  name: string;
  type: TierType;
  section?: string;
  seatedCapacity: number;
  priceIdr: string;
  totalQuota: string;
  isActive: boolean;
  optional: boolean;
  sortOrder: number;
}

function buildZonesFromPreset(presetKey: VenuePresetKey): ZoneFormState[] {
  const preset = VENUE_PRESETS[presetKey];
  return preset.zones.map((zone, index) => ({
    zoneKey: zone.zoneKey,
    name: zone.name,
    type: zone.type,
    section: zone.section,
    seatedCapacity:
      zone.type === 'SEATED' && zone.rows && zone.seatsPerRow
        ? zone.rows.length * zone.seatsPerRow
        : 0,
    priceIdr: String(zone.defaultPriceIdr),
    totalQuota: String(zone.defaultQuota ?? 50),
    isActive: true,
    optional: zone.optional,
    sortOrder: index + 1,
  }));
}

function toLocalDateTimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getDefaultStartEnd() {
  const start = new Date();
  start.setDate(start.getDate() + 14);
  start.setHours(19, 0, 0, 0);
  const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
  return {
    startAt: toLocalDateTimeInputValue(start),
    endAt: toLocalDateTimeInputValue(end),
  };
}

function NewEventFormContent() {
  const router = useRouter();
  const defaults = useMemo(() => getDefaultStartEnd(), []);

  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [category, setCategory] = useState<EventCategory>('CONCERT');
  const [venueName, setVenueName] = useState('');
  const [city, setCity] = useState('');
  const [description, setDescription] = useState('');
  const [startAt, setStartAt] = useState(defaults.startAt);
  const [endAt, setEndAt] = useState(defaults.endAt);
  const [bannerUrl, setBannerUrl] = useState<string>(
    BANNER_PRESETS[0]?.url ?? '/banners/concert-hall.svg',
  );
  const [venuePreset, setVenuePreset] = useState<VenuePresetKey>('INTIMATE_THEATER');
  const [zones, setZones] = useState<ZoneFormState[]>(() =>
    buildZonesFromPreset('INTIMATE_THEATER'),
  );
  const [status, setStatus] = useState<'DRAFT' | 'PUBLISHED'>('PUBLISHED');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handlePresetChange = (nextPreset: VenuePresetKey) => {
    setVenuePreset(nextPreset);
    setZones(buildZonesFromPreset(nextPreset));
  };

  const activeCount = useMemo(
    () => zones.filter((zone) => zone.isActive).length,
    [zones],
  );

  const totalConfiguredCapacity = useMemo(() => {
    return zones.reduce((sum, zone) => {
      if (!zone.isActive) {
        return sum;
      }
      if (zone.type === 'SEATED') {
        return sum + zone.seatedCapacity;
      }
      const quota = Number(zone.totalQuota);
      return sum + (Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : 0);
    }, 0);
  }, [zones]);

  const updateZone = (zoneKey: string, patch: Partial<ZoneFormState>) => {
    setZones((prev) =>
      prev.map((zone) =>
        zone.zoneKey === zoneKey ? { ...zone, ...patch } : zone,
      ),
    );
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);

    const trimmedTitle = title.trim();
    const trimmedDesc = description.trim();
    const trimmedVenue = venueName.trim();
    const trimmedCity = city.trim();
    const trimmedBanner = bannerUrl.trim();
    const trimmedSlug = slug.trim();

    if (trimmedTitle.length < 3) {
      setFormError('Judul event minimal 3 karakter.');
      return;
    }
    if (trimmedDesc.length < 10) {
      setFormError('Deskripsi event minimal 10 karakter.');
      return;
    }
    if (trimmedVenue.length < 2 || trimmedCity.length < 2) {
      setFormError('Nama venue dan kota wajib diisi.');
      return;
    }
    if (
      !trimmedBanner.startsWith('/') &&
      !/^https?:\/\//i.test(trimmedBanner)
    ) {
      setFormError(
        'Banner URL harus berupa path root-relative (/banners/...) atau URL http(s)://.',
      );
      return;
    }

    const parsedStart = new Date(startAt);
    const parsedEnd = new Date(endAt);
    if (
      Number.isNaN(parsedStart.getTime()) ||
      Number.isNaN(parsedEnd.getTime()) ||
      parsedEnd.getTime() <= parsedStart.getTime()
    ) {
      setFormError('Waktu selesai harus lebih lambat dari waktu mulai.');
      return;
    }

    if (activeCount === 0) {
      setFormError('Aktifkan minimal 1 kategori/zona tiket.');
      return;
    }

    const tiersPayload = [];
    for (const zone of zones) {
      const parsedPrice = Number(zone.priceIdr);
      if (!Number.isInteger(parsedPrice) || parsedPrice < 0) {
        setFormError(`Harga untuk zona "${zone.name}" harus berupa angka bulat >= 0.`);
        return;
      }
      const parsedQuota = Number(zone.totalQuota);
      if (
        zone.isActive &&
        zone.type === 'QUOTA' &&
        (!Number.isInteger(parsedQuota) || parsedQuota <= 0)
      ) {
        setFormError(`Kuota untuk zona aktif "${zone.name}" harus lebih dari 0.`);
        return;
      }

      tiersPayload.push({
        zoneKey: zone.zoneKey,
        name: zone.name.trim() || zone.zoneKey,
        type: zone.type,
        priceIdr: parsedPrice,
        totalQuota:
          zone.type === 'QUOTA'
            ? Number.isInteger(parsedQuota) && parsedQuota >= 0
              ? parsedQuota
              : 0
            : undefined,
        isActive: zone.isActive,
        sortOrder: zone.sortOrder,
      });
    }

    setSubmitting(true);
    try {
      const created = await apiFetch<{ event: EventSummary }>(
        '/api/organizer/events',
        {
          method: 'POST',
          body: JSON.stringify({
            title: trimmedTitle,
            slug: trimmedSlug || undefined,
            description: trimmedDesc,
            category,
            venueName: trimmedVenue,
            city: trimmedCity,
            bannerUrl: trimmedBanner,
            startAt: parsedStart.toISOString(),
            endAt: parsedEnd.toISOString(),
            venuePreset,
            status,
            tiers: tiersPayload,
          }),
        },
      );
      router.push(`/organizer/events/${created.event.id}`);
    } catch (err) {
      if (err instanceof ApiError) {
        setFormError(err.message);
      } else {
        setFormError(
          err instanceof Error ? err.message : 'Gagal membuat event baru.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-3 border-b border-border pb-5">
        <Link
          href="/organizer"
          className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Dashboard Organizer</span>
        </Link>
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-ink">
            Buat Event Baru
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Pilih tata letak venue, aktifkan zona kursi atau kuota, dan atur harga tiket dalam Rupiah.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <section
          aria-label="Informasi dasar event"
          className="rounded-lg border border-border bg-surface p-5 space-y-4"
        >
          <h2 className="font-display text-lg font-bold text-ink">
            1. Informasi Dasar & Jadwal
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label
                htmlFor="event-title"
                className="block text-xs font-semibold text-ink"
              >
                Judul Event
              </label>
              <input
                id="event-title"
                type="text"
                required
                minLength={3}
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Contoh: Malam Akustik Senja Jakarta"
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink focus:border-ink"
              />
            </div>

            <div>
              <label
                htmlFor="event-slug"
                className="block text-xs font-semibold text-ink"
              >
                Slug URL (Opsional)
              </label>
              <input
                id="event-slug"
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                placeholder="otomatis-dari-judul"
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 font-mono text-sm text-ink focus:border-ink"
              />
            </div>

            <div>
              <label
                htmlFor="event-category"
                className="block text-xs font-semibold text-ink"
              >
                Kategori
              </label>
              <select
                id="event-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as EventCategory)}
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink focus:border-ink"
              >
                <option value="CONCERT">Konser</option>
                <option value="FESTIVAL">Festival</option>
                <option value="THEATER">Teater</option>
                <option value="SEMINAR">Seminar</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="event-venue"
                className="block text-xs font-semibold text-ink"
              >
                Nama Venue
              </label>
              <input
                id="event-venue"
                type="text"
                required
                minLength={2}
                maxLength={160}
                value={venueName}
                onChange={(e) => setVenueName(e.target.value)}
                placeholder="Gedung Kesenian Jakarta"
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink focus:border-ink"
              />
            </div>

            <div>
              <label
                htmlFor="event-city"
                className="block text-xs font-semibold text-ink"
              >
                Kota
              </label>
              <input
                id="event-city"
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Jakarta"
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 text-sm text-ink focus:border-ink"
              />
            </div>

            <div>
              <label
                htmlFor="event-start"
                className="block text-xs font-semibold text-ink"
              >
                Waktu Mulai
              </label>
              <input
                id="event-start"
                type="datetime-local"
                required
                value={startAt}
                onChange={(e) => setStartAt(e.target.value)}
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 font-mono text-sm text-ink focus:border-ink"
              />
            </div>

            <div>
              <label
                htmlFor="event-end"
                className="block text-xs font-semibold text-ink"
              >
                Waktu Selesai
              </label>
              <input
                id="event-end"
                type="datetime-local"
                required
                value={endAt}
                onChange={(e) => setEndAt(e.target.value)}
                className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 font-mono text-sm text-ink focus:border-ink"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="event-description"
                className="block text-xs font-semibold text-ink"
              >
                Deskripsi Event
              </label>
              <textarea
                id="event-description"
                required
                minLength={10}
                maxLength={5000}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Jelaskan susunan acara, penampil, dan informasi pintu masuk untuk pembeli..."
                className="mt-1.5 w-full rounded-md border border-border bg-canvas p-3 text-sm text-ink focus:border-ink"
              />
            </div>
          </div>
        </section>

        <section
          aria-label="Pilih banner event"
          className="rounded-lg border border-border bg-surface p-5 space-y-4"
        >
          <h2 className="font-display text-lg font-bold text-ink">
            2. Banner Event
          </h2>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
            {BANNER_PRESETS.map((preset) => {
              const selected = bannerUrl === preset.url;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setBannerUrl(preset.url)}
                  aria-pressed={selected}
                  className={`flex flex-col overflow-hidden rounded-md border text-left transition-colors ${
                    selected
                      ? 'border-[1.5px] border-vermilion bg-canvas'
                      : 'border-border bg-surface hover:border-ink'
                  }`}
                >
                  <div className="aspect-[16/9] w-full bg-muted">
                    <img
                      src={preset.url}
                      alt={preset.label}
                      width={320}
                      height={180}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                    <span className="truncate text-[11px] font-semibold text-ink">
                      {preset.label}
                    </span>
                    {selected && (
                      <Check
                        className="h-3.5 w-3.5 shrink-0 text-vermilion"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div>
            <label
              htmlFor="event-banner-url"
              className="block text-xs font-semibold text-ink"
            >
              URL Banner (Preset atau URL Kustom)
            </label>
            <input
              id="event-banner-url"
              type="text"
              required
              value={bannerUrl}
              onChange={(e) => setBannerUrl(e.target.value)}
              placeholder="/banners/concert-hall.svg atau https://..."
              className="mt-1.5 min-h-[44px] w-full rounded-md border border-border bg-canvas px-3 font-mono text-sm text-ink focus:border-ink"
            />
          </div>
        </section>

        <section
          aria-label="Tata letak venue dan kategori tiket"
          className="rounded-lg border border-border bg-surface p-5 space-y-5"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">
              3. Preset Tata Letak Venue & Zona Harga
            </h2>
            <span className="font-mono text-xs font-semibold tabular-nums text-ink-secondary">
              Total Kapasitas Aktif: {totalConfiguredCapacity} tiket
            </span>
          </div>

          <div
            role="radiogroup"
            aria-label="Pilih preset venue"
            className="grid grid-cols-1 gap-3 md:grid-cols-3"
          >
            {(Object.keys(VENUE_PRESETS) as VenuePresetKey[]).map((key) => {
              const preset = VENUE_PRESETS[key];
              const selected = venuePreset === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => handlePresetChange(key)}
                  className={`flex min-h-[44px] flex-col justify-between gap-2 rounded-md border p-4 text-left transition-colors ${
                    selected
                      ? 'border-[1.5px] border-vermilion bg-canvas'
                      : 'border-border bg-surface hover:border-ink'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-base font-bold text-ink">
                      {preset.name}
                    </span>
                    <span className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold text-ink">
                      {preset.supportsSeatMap ? 'Seat Map' : 'Kuota'}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-ink-secondary">
                    {preset.description}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">
              Konfigurasi Zona & Tier Tiket
            </h3>
            {zones.map((zone) => {
              const disableUncheck = zone.isActive && activeCount <= 1;
              return (
                <div
                  key={zone.zoneKey}
                  className={`rounded-md border p-4 ${
                    zone.isActive
                      ? 'border-ink/30 bg-canvas'
                      : 'border-border bg-muted/60 opacity-75'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex min-h-[40px] items-center gap-2.5 text-sm font-semibold text-ink">
                      <input
                        type="checkbox"
                        checked={zone.isActive}
                        disabled={disableUncheck}
                        onChange={(e) =>
                          updateZone(zone.zoneKey, {
                            isActive: e.target.checked,
                          })
                        }
                        className="h-4 w-4 accent-vermilion"
                      />
                      <span>{zone.name}</span>
                    </label>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px] font-semibold uppercase text-ink">
                        {zone.type === 'SEATED'
                          ? `SEATED (${zone.seatedCapacity} kursi)`
                          : 'QUOTA'}
                      </span>
                      <span className="font-mono text-xs text-ink-secondary">
                        {zone.optional ? 'Opsional' : 'Zona Utama'}
                      </span>
                    </div>
                  </div>

                  {zone.isActive && (
                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label
                          htmlFor={`zone-name-${zone.zoneKey}`}
                          className="block text-xs font-medium text-ink-secondary"
                        >
                          Label Tier
                        </label>
                        <input
                          id={`zone-name-${zone.zoneKey}`}
                          type="text"
                          required
                          value={zone.name}
                          onChange={(e) =>
                            updateZone(zone.zoneKey, { name: e.target.value })
                          }
                          className="mt-1 min-h-[40px] w-full rounded-md border border-border bg-surface px-3 text-sm text-ink focus:border-ink"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`zone-price-${zone.zoneKey}`}
                          className="block text-xs font-medium text-ink-secondary"
                        >
                          Harga (IDR)
                        </label>
                        <input
                          id={`zone-price-${zone.zoneKey}`}
                          type="number"
                          min={0}
                          step={1000}
                          required
                          value={zone.priceIdr}
                          onChange={(e) =>
                            updateZone(zone.zoneKey, {
                              priceIdr: e.target.value,
                            })
                          }
                          className="mt-1 min-h-[40px] w-full rounded-md border border-border bg-surface px-3 font-mono text-sm text-ink focus:border-ink"
                        />
                        <div className="mt-0.5 font-mono text-[11px] text-ink-secondary">
                          {formatIdr(Number(zone.priceIdr) || 0)}
                        </div>
                      </div>

                      {zone.type === 'QUOTA' ? (
                        <div>
                          <label
                            htmlFor={`zone-quota-${zone.zoneKey}`}
                            className="block text-xs font-medium text-ink-secondary"
                          >
                            Kuota Tiket
                          </label>
                          <input
                            id={`zone-quota-${zone.zoneKey}`}
                            type="number"
                            min={1}
                            step={1}
                            required
                            value={zone.totalQuota}
                            onChange={(e) =>
                              updateZone(zone.zoneKey, {
                                totalQuota: e.target.value,
                              })
                            }
                            className="mt-1 min-h-[40px] w-full rounded-md border border-border bg-surface px-3 font-mono text-sm text-ink focus:border-ink"
                          />
                        </div>
                      ) : (
                        <div className="flex flex-col justify-center">
                          <span className="text-xs font-medium text-ink-secondary">
                            Kapasitas Kursi
                          </span>
                          <span className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                            {zone.seatedCapacity} kursi ({zone.section})
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <section
          aria-label="Status publikasi"
          className="rounded-lg border border-border bg-surface p-5 space-y-3"
        >
          <h2 className="font-display text-lg font-bold text-ink">
            4. Status Publikasi
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setStatus('PUBLISHED')}
              aria-pressed={status === 'PUBLISHED'}
              className={`min-h-[44px] rounded-md border p-3.5 text-left transition-colors ${
                status === 'PUBLISHED'
                  ? 'border-[1.5px] border-vermilion bg-canvas'
                  : 'border-border bg-surface hover:border-ink'
              }`}
            >
              <div className="text-sm font-bold text-ink">
                Publikasikan Langsung (PUBLISHED)
              </div>
              <div className="mt-0.5 text-xs text-ink-secondary">
                Event langsung tampil di katalog publik dan siap menerima pemesanan.
              </div>
            </button>

            <button
              type="button"
              onClick={() => setStatus('DRAFT')}
              aria-pressed={status === 'DRAFT'}
              className={`min-h-[44px] rounded-md border p-3.5 text-left transition-colors ${
                status === 'DRAFT'
                  ? 'border-[1.5px] border-vermilion bg-canvas'
                  : 'border-border bg-surface hover:border-ink'
              }`}
            >
              <div className="text-sm font-bold text-ink">
                Simpan sebagai Draft (DRAFT)
              </div>
              <div className="mt-0.5 text-xs text-ink-secondary">
                Belum tampil di katalog publik sampai Anda menerbitkannya dari halaman detail.
              </div>
            </button>
          </div>
        </section>

        {formError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-error-ink/40 bg-error-bg p-4 text-sm text-error-ink"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3">
          <Link
            href="/organizer"
            className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border bg-surface px-5 text-sm font-semibold text-ink hover:border-ink"
          >
            Batal
          </Link>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-vermilion px-6 text-sm font-bold text-surface transition-colors hover:bg-vermilion-hover disabled:opacity-60"
          >
            {submitting
              ? 'Menyimpan Event...'
              : status === 'PUBLISHED'
                ? 'Buat & Publikasikan Event'
                : 'Simpan Draft Event'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function NewOrganizerEventPage() {
  return (
    <OrganizerGuard>
      <NewEventFormContent />
    </OrganizerGuard>
  );
}
