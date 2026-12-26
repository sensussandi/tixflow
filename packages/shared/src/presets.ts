export const MAX_TICKETS_PER_ORDER = 4;
export const HOLD_DURATION_SECONDS = 600;
export const SERVICE_FEE_RATE = 0.05;

export type VenuePresetKey = 'INTIMATE_THEATER' | 'CONCERT_HALL' | 'OPEN_FIELD';
export type TierType = 'QUOTA' | 'SEATED';

export interface ZoneDefinition {
  zoneKey: string;
  name: string;
  type: TierType;
  section?: string;
  rows?: readonly string[];
  seatsPerRow?: number;
  defaultPriceIdr: number;
  defaultQuota?: number;
  optional: boolean;
}

export interface VenuePresetDefinition {
  key: VenuePresetKey;
  name: string;
  description: string;
  supportsSeatMap: boolean;
  totalSeatedCapacity: number;
  zones: readonly ZoneDefinition[];
}

export interface GeneratedSeat {
  section: string;
  rowLabel: string;
  seatNumber: number;
  zoneKey: string;
}

export interface BannerPreset {
  id: string;
  label: string;
  url: string;
  category: 'CONCERT' | 'FESTIVAL' | 'THEATER' | 'SEMINAR';
}

export const VENUE_PRESETS: Record<VenuePresetKey, VenuePresetDefinition> = {
  INTIMATE_THEATER: {
    key: 'INTIMATE_THEATER',
    name: 'Intimate Theater',
    description: '40 seated capacity (VIP Rows A-B, Regular Rows C-E) with optional standing area.',
    supportsSeatMap: true,
    totalSeatedCapacity: 40,
    zones: [
      {
        zoneKey: 'vip_seated',
        name: 'VIP Seated',
        type: 'SEATED',
        section: 'VIP',
        rows: ['A', 'B'],
        seatsPerRow: 8,
        defaultPriceIdr: 450_000,
        optional: false,
      },
      {
        zoneKey: 'regular_seated',
        name: 'Regular Seated',
        type: 'SEATED',
        section: 'REGULAR',
        rows: ['C', 'D', 'E'],
        seatsPerRow: 8,
        defaultPriceIdr: 250_000,
        optional: false,
      },
      {
        zoneKey: 'standing',
        name: 'Standing',
        type: 'QUOTA',
        defaultPriceIdr: 150_000,
        defaultQuota: 50,
        optional: true,
      },
    ],
  },
  CONCERT_HALL: {
    key: 'CONCERT_HALL',
    name: 'Concert Hall',
    description: '96 seated capacity (VIP Rows A-C, Tribune Rows D-H) with optional festival standing.',
    supportsSeatMap: true,
    totalSeatedCapacity: 96,
    zones: [
      {
        zoneKey: 'vip_seated',
        name: 'VIP Seated',
        type: 'SEATED',
        section: 'VIP',
        rows: ['A', 'B', 'C'],
        seatsPerRow: 12,
        defaultPriceIdr: 1_250_000,
        optional: false,
      },
      {
        zoneKey: 'tribune_seated',
        name: 'Tribune Seated',
        type: 'SEATED',
        section: 'TRIBUNE',
        rows: ['D', 'E', 'F', 'G', 'H'],
        seatsPerRow: 12,
        defaultPriceIdr: 650_000,
        optional: false,
      },
      {
        zoneKey: 'festival_standing',
        name: 'Festival Standing',
        type: 'QUOTA',
        defaultPriceIdr: 450_000,
        defaultQuota: 120,
        optional: true,
      },
    ],
  },
  OPEN_FIELD: {
    key: 'OPEN_FIELD',
    name: 'Open Field',
    description: 'Quota-only outdoor venue with no assigned seating.',
    supportsSeatMap: false,
    totalSeatedCapacity: 0,
    zones: [
      {
        zoneKey: 'early_bird',
        name: 'Early Bird',
        type: 'QUOTA',
        defaultPriceIdr: 200_000,
        defaultQuota: 100,
        optional: true,
      },
      {
        zoneKey: 'presale',
        name: 'Presale',
        type: 'QUOTA',
        defaultPriceIdr: 300_000,
        defaultQuota: 200,
        optional: true,
      },
      {
        zoneKey: 'festival',
        name: 'Festival',
        type: 'QUOTA',
        defaultPriceIdr: 400_000,
        defaultQuota: 300,
        optional: false,
      },
    ],
  },
};

export const BANNER_PRESETS: readonly BannerPreset[] = [
  {
    id: 'concert-hall',
    label: 'Concert Hall Lights',
    url: '/banners/concert-hall.svg',
    category: 'CONCERT',
  },
  {
    id: 'intimate-theater',
    label: 'Intimate Theater Stage',
    url: '/banners/intimate-theater.svg',
    category: 'THEATER',
  },
  {
    id: 'open-field',
    label: 'Open Air Festival',
    url: '/banners/open-field.svg',
    category: 'FESTIVAL',
  },
  {
    id: 'midnight-stage',
    label: 'Midnight Stage',
    url: '/banners/midnight-stage.svg',
    category: 'CONCERT',
  },
  {
    id: 'tech-summit',
    label: 'Auditorium Summit',
    url: '/banners/tech-summit.svg',
    category: 'SEMINAR',
  },
];

export function generateSeatsFromPreset(
  presetKey: VenuePresetKey,
  activeZones?: readonly string[],
): GeneratedSeat[] {
  const preset = VENUE_PRESETS[presetKey];
  if (!preset.supportsSeatMap) {
    return [];
  }

  const activeSet = activeZones ? new Set(activeZones) : null;
  const generated: GeneratedSeat[] = [];

  for (const zone of preset.zones) {
    if (zone.type !== 'SEATED' || !zone.section || !zone.rows || !zone.seatsPerRow) {
      continue;
    }
    if (activeSet && !activeSet.has(zone.zoneKey)) {
      continue;
    }

    for (const rowLabel of zone.rows) {
      for (let seatNumber = 1; seatNumber <= zone.seatsPerRow; seatNumber += 1) {
        generated.push({
          section: zone.section,
          rowLabel,
          seatNumber,
          zoneKey: zone.zoneKey,
        });
      }
    }
  }

  return generated;
}
