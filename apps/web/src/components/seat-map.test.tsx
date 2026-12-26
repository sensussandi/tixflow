import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SeatMap } from './seat-map';
import { TicketSelector } from './ticket-selector';
import type { EventSummary, SeatView, TicketTier } from '@/lib/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('./auth-provider', () => ({
  useAuth: () => ({
    user: {
      id: 'user-1',
      email: 'buyer@tixflow.local',
      name: 'Budi Santoso',
      role: 'BUYER',
      isEphemeral: false,
    },
    loading: false,
    error: null,
    refresh: vi.fn(),
    logout: vi.fn(),
    demoLoginBuyer: vi.fn(),
    demoLoginOrganizer: vi.fn(),
  }),
}));

const sampleEvent: EventSummary = {
  id: 'event-1',
  slug: 'aurora-symphony-night-2027',
  title: 'Aurora Symphony Night',
  description: 'Konser orkestra dan elektronik.',
  category: 'CONCERT',
  venueName: 'Jakarta Concert Hall',
  city: 'Jakarta',
  bannerUrl: '/banners/concert-hall.svg',
  startAt: '2027-02-14T12:00:00.000Z',
  endAt: '2027-02-14T15:30:00.000Z',
  venuePreset: 'CONCERT_HALL',
  isDemoProtected: true,
  status: 'PUBLISHED',
  minPriceIdr: 450_000,
  totalCapacity: 126,
  availableCapacity: 124,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};

const vipTier: TicketTier = {
  id: 'tier-vip',
  eventId: 'event-1',
  name: 'VIP Seated',
  zoneKey: 'vip_seated',
  type: 'SEATED',
  priceIdr: 1_000_000,
  totalQuota: 6,
  availableQuota: 4,
  isActive: true,
  sortOrder: 1,
};

const standingTier: TicketTier = {
  id: 'tier-standing',
  eventId: 'event-1',
  name: 'Festival Standing',
  zoneKey: 'festival_standing',
  type: 'QUOTA',
  priceIdr: 400_000,
  totalQuota: 120,
  availableQuota: 120,
  isActive: true,
  sortOrder: 2,
};

const sampleSeats: SeatView[] = [
  { id: 's-1', tierId: 'tier-vip', section: 'VIP', rowLabel: 'A', seatNumber: 1, effectiveStatus: 'AVAILABLE' },
  { id: 's-2', tierId: 'tier-vip', section: 'VIP', rowLabel: 'A', seatNumber: 2, effectiveStatus: 'AVAILABLE' },
  { id: 's-3', tierId: 'tier-vip', section: 'VIP', rowLabel: 'A', seatNumber: 3, effectiveStatus: 'HELD' },
  { id: 's-4', tierId: 'tier-vip', section: 'VIP', rowLabel: 'A', seatNumber: 4, effectiveStatus: 'SOLD' },
  { id: 's-5', tierId: 'tier-vip', section: 'VIP', rowLabel: 'A', seatNumber: 5, effectiveStatus: 'AVAILABLE' },
  { id: 's-6', tierId: 'tier-vip', section: 'VIP', rowLabel: 'A', seatNumber: 6, effectiveStatus: 'AVAILABLE' },
];

describe('SeatMap', () => {
  const tiersById = new Map<string, TicketTier>([[vipTier.id, vipTier]]);

  it('renders AVAILABLE, SELECTED, HELD, and SOLD seats with distinct accessible labels and status indicators', () => {
    render(
      <SeatMap
        seats={sampleSeats}
        tiersById={tiersById}
        selectedSeatIds={['s-2']}
        onToggleSeat={vi.fn()}
      />,
    );

    expect(screen.getByText(/STAGE \/ PANGGUNG/i)).toBeInTheDocument();

    const availableSeat = screen.getByRole('button', { name: /A-01.*tersedia/i });
    const selectedSeat = screen.getByRole('button', { name: /A-02.*dipilih/i });
    const heldSeat = screen.getByRole('button', { name: /A-03.*ditahan/i });
    const soldSeat = screen.getByRole('button', { name: /A-04.*terjual/i });

    expect(availableSeat).toHaveAttribute('data-seat-status', 'AVAILABLE');
    expect(availableSeat).toHaveAttribute('aria-pressed', 'false');
    expect(availableSeat).not.toBeDisabled();

    expect(selectedSeat).toHaveAttribute('data-seat-status', 'SELECTED');
    expect(selectedSeat).toHaveAttribute('aria-pressed', 'true');
    expect(selectedSeat).not.toBeDisabled();

    expect(heldSeat).toHaveAttribute('data-seat-status', 'HELD');
    expect(heldSeat).toBeDisabled();

    expect(soldSeat).toHaveAttribute('data-seat-status', 'SOLD');
    expect(soldSeat).toBeDisabled();
  });

  it('does NOT call onToggleSeat when clicking HELD or SOLD seats', () => {
    const onToggleSeat = vi.fn();

    render(
      <SeatMap
        seats={sampleSeats}
        tiersById={tiersById}
        selectedSeatIds={[]}
        onToggleSeat={onToggleSeat}
      />,
    );

    const heldSeat = screen.getByRole('button', { name: /A-03.*ditahan/i });
    const soldSeat = screen.getByRole('button', { name: /A-04.*terjual/i });

    fireEvent.click(heldSeat);
    fireEvent.click(soldSeat);

    expect(onToggleSeat).not.toHaveBeenCalled();
  });

  it('calls onToggleSeat with seatId when clicking an AVAILABLE seat', async () => {
    const user = userEvent.setup();
    const onToggleSeat = vi.fn();

    render(
      <SeatMap
        seats={sampleSeats}
        tiersById={tiersById}
        selectedSeatIds={[]}
        onToggleSeat={onToggleSeat}
      />,
    );

    const availableSeat = screen.getByRole('button', { name: /A-01.*tersedia/i });
    await user.click(availableSeat);

    expect(onToggleSeat).toHaveBeenCalledTimes(1);
    expect(onToggleSeat).toHaveBeenCalledWith('s-1');
  });
});

describe('TicketSelector', () => {
  it('enforces max 4 tickets total across selected seats and quota items', async () => {
    const user = userEvent.setup();

    render(
      <TicketSelector
        event={sampleEvent}
        tiers={[vipTier, standingTier]}
        seats={sampleSeats}
        activeOrder={null}
        serverOffsetMs={0}
        onRefreshEvent={vi.fn()}
        onActiveOrderChanged={vi.fn()}
      />,
    );

    // Select 2 seats (A-01 and A-02)
    await user.click(screen.getByRole('button', { name: /A-01.*tersedia/i }));
    await user.click(screen.getByRole('button', { name: /A-02.*tersedia/i }));

    // Add 2 quota tickets from Festival Standing
    const addStandingButton = screen.getByRole('button', {
      name: /Tambah tiket Festival Standing/i,
    });
    await user.click(addStandingButton);
    await user.click(addStandingButton);

    // Total should be 4 / 4
    expect(screen.getByText(/4 \/ 4 tiket/i)).toBeInTheDocument();

    // Further additions on both quota and unselected seats must be disabled
    expect(addStandingButton).toBeDisabled();
    const unselectedSeat = screen.getByRole('button', { name: /A-05.*tersedia/i });
    expect(unselectedSeat).toBeDisabled();

    // Already selected seat and decrement button remain enabled
    const selectedSeat = screen.getByRole('button', { name: /A-01.*dipilih/i });
    expect(selectedSeat).not.toBeDisabled();
    const removeStandingButton = screen.getByRole('button', {
      name: /Kurangi tiket Festival Standing/i,
    });
    expect(removeStandingButton).not.toBeDisabled();

    // Live subtotal (2*1_000_000 + 2*400_000 = 2_800_000), fee 5% = 140_000, total = 2_940_000
    const summary = screen.getByRole('region', { name: /Ringkasan pesanan/i });
    expect(within(summary).getByText('Rp 2.800.000')).toBeInTheDocument();
    expect(within(summary).getByText('Rp 140.000')).toBeInTheDocument();
    expect(within(summary).getByText('Rp 2.940.000')).toBeInTheDocument();

    // Decrementing quota re-enables additions
    await user.click(removeStandingButton);
    expect(screen.getByText(/3 \/ 4 tiket/i)).toBeInTheDocument();
    expect(addStandingButton).not.toBeDisabled();
    expect(unselectedSeat).not.toBeDisabled();
  });
});
