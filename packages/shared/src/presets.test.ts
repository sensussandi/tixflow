import { describe, expect, it } from 'vitest';
import {
  BANNER_PRESETS,
  HOLD_DURATION_SECONDS,
  MAX_TICKETS_PER_ORDER,
  SERVICE_FEE_RATE,
  VENUE_PRESETS,
  generateSeatsFromPreset,
} from './presets.js';

describe('VENUE_PRESETS and generateSeatsFromPreset', () => {
  it('defines expected booking rule constants', () => {
    expect(MAX_TICKETS_PER_ORDER).toBe(4);
    expect(HOLD_DURATION_SECONDS).toBe(600);
    expect(SERVICE_FEE_RATE).toBe(0.05);
    expect(BANNER_PRESETS.length).toBeGreaterThanOrEqual(3);
  });

  it('generates 40 seats for INTIMATE_THEATER (16 VIP + 24 Regular)', () => {
    const preset = VENUE_PRESETS.INTIMATE_THEATER;
    expect(preset.supportsSeatMap).toBe(true);

    const seats = generateSeatsFromPreset('INTIMATE_THEATER', [
      'vip_seated',
      'regular_seated',
    ]);
    const vipSeats = seats.filter((seat) => seat.zoneKey === 'vip_seated');
    const regularSeats = seats.filter((seat) => seat.zoneKey === 'regular_seated');

    expect(seats).toHaveLength(40);
    expect(vipSeats).toHaveLength(16);
    expect(regularSeats).toHaveLength(24);
    expect(new Set(vipSeats.map((seat) => seat.rowLabel))).toEqual(new Set(['A', 'B']));
    expect(new Set(regularSeats.map((seat) => seat.rowLabel))).toEqual(
      new Set(['C', 'D', 'E']),
    );
    expect(vipSeats[0]).toEqual({
      section: 'VIP',
      rowLabel: 'A',
      seatNumber: 1,
      zoneKey: 'vip_seated',
    });
    expect(regularSeats.at(-1)).toEqual({
      section: 'REGULAR',
      rowLabel: 'E',
      seatNumber: 8,
      zoneKey: 'regular_seated',
    });
  });

  it('generates 96 seats for CONCERT_HALL (36 VIP + 60 Tribune) and ignores quota zones', () => {
    const preset = VENUE_PRESETS.CONCERT_HALL;
    expect(preset.supportsSeatMap).toBe(true);

    const seats = generateSeatsFromPreset('CONCERT_HALL', [
      'vip_seated',
      'tribune_seated',
      'festival_standing',
    ]);
    const vipSeats = seats.filter((seat) => seat.zoneKey === 'vip_seated');
    const tribuneSeats = seats.filter((seat) => seat.zoneKey === 'tribune_seated');

    expect(seats).toHaveLength(96);
    expect(vipSeats).toHaveLength(36);
    expect(tribuneSeats).toHaveLength(60);
    expect(new Set(vipSeats.map((seat) => seat.rowLabel))).toEqual(
      new Set(['A', 'B', 'C']),
    );
    expect(new Set(tribuneSeats.map((seat) => seat.rowLabel))).toEqual(
      new Set(['D', 'E', 'F', 'G', 'H']),
    );
    expect(vipSeats.at(-1)?.seatNumber).toBe(12);
    expect(tribuneSeats.at(-1)).toEqual({
      section: 'TRIBUNE',
      rowLabel: 'H',
      seatNumber: 12,
      zoneKey: 'tribune_seated',
    });
  });

  it('generates only active seated zones when filtered', () => {
    const seats = generateSeatsFromPreset('CONCERT_HALL', ['vip_seated']);
    expect(seats).toHaveLength(36);
    expect(seats.every((seat) => seat.zoneKey === 'vip_seated')).toBe(true);
  });

  it('generates 0 seats for OPEN_FIELD and marks supportsSeatMap false', () => {
    expect(VENUE_PRESETS.OPEN_FIELD.supportsSeatMap).toBe(false);
    expect(generateSeatsFromPreset('OPEN_FIELD', ['early_bird', 'festival'])).toEqual([]);
  });
});
