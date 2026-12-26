import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QrScanner } from './qr-scanner';
import { formatDateTime } from '@/lib/format';

vi.mock('html5-qrcode', () => ({
  Html5Qrcode: vi.fn().mockImplementation(() => ({
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    clear: vi.fn(),
  })),
}));

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('QrScanner', () => {
  const eventId = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('submits manual ticketCode to POST /api/checkin/verify and renders green SUCCESS banner with owner name, tier, and seat label', async () => {
    const user = userEvent.setup();
    const onCheckedIn = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          status: 'SUCCESS',
          ticket: {
            id: 'ticket-1',
            ticketCode: 'TIX-ABCD-1234',
            ownerName: 'Budi Santoso',
            ownerEmail: 'budi@tixflow.local',
            tierName: 'VIP Seated',
            seatLabel: 'A-04',
            checkedInAt: '2027-02-14T11:30:00.000Z',
          },
        },
        200,
      ),
    );

    render(<QrScanner eventId={eventId} onCheckedIn={onCheckedIn} />);

    const input = screen.getByLabelText(/Kode Tiket Manual/i);
    await user.type(input, 'tix-abcd-1234');
    await user.click(screen.getByRole('button', { name: /Verifikasi Tiket/i }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/checkin\/verify$/);
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('include');
    expect(JSON.parse(String(init?.body))).toEqual({
      eventId,
      ticketCode: 'TIX-ABCD-1234',
    });

    const banner = await screen.findByTestId('checkin-result-banner');
    expect(banner).toHaveAttribute('data-checkin-status', 'SUCCESS');
    expect(banner).toHaveTextContent(/Check-in Berhasil/i);
    expect(banner).toHaveTextContent('Budi Santoso');
    expect(banner).toHaveTextContent('VIP Seated');
    expect(banner).toHaveTextContent('A-04');
    expect(banner).toHaveTextContent('TIX-ABCD-1234');
    expect(onCheckedIn).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'SUCCESS' }),
    );
  });

  it('renders amber warning banner displaying checkedInAt timestamp on 409 ALREADY_USED response', async () => {
    const user = userEvent.setup();
    const checkedInAt = '2027-02-14T11:15:00.000Z';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          status: 'ALREADY_USED',
          checkedInAt,
          ticket: {
            id: 'ticket-2',
            ticketCode: 'TIX-USED-9999',
            ownerName: 'Siti Rahma',
            ownerEmail: 'siti@tixflow.local',
            tierName: 'Regular Seated',
            seatLabel: 'C-02',
            checkedInAt,
          },
        },
        409,
      ),
    );

    render(<QrScanner eventId={eventId} />);

    await user.type(screen.getByLabelText(/Kode Tiket Manual/i), 'TIX-USED-9999');
    await user.click(screen.getByRole('button', { name: /Verifikasi Tiket/i }));

    const banner = await screen.findByTestId('checkin-result-banner');
    expect(banner).toHaveAttribute('data-checkin-status', 'ALREADY_USED');
    expect(banner).toHaveTextContent(/Sudah Digunakan/i);
    expect(banner).toHaveTextContent('Siti Rahma');
    expect(banner).toHaveTextContent(formatDateTime(checkedInAt));
  });

  it('renders red error banner with clear status message on 400 CANCELLED and 400 INVALID responses', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(
          {
            status: 'CANCELLED',
            ticket: {
              id: 'ticket-3',
              ticketCode: 'TIX-CANC-0001',
              ownerName: 'Andi Wijaya',
              ownerEmail: 'andi@tixflow.local',
              tierName: 'Festival Standing',
              seatLabel: null,
              checkedInAt: null,
              cancelledAt: '2027-02-14T09:00:00.000Z',
            },
          },
          400,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            status: 'INVALID',
            message: 'Tiket tidak ditemukan',
          },
          400,
        ),
      );

    render(<QrScanner eventId={eventId} />);

    const input = screen.getByLabelText(/Kode Tiket Manual/i);
    const submitBtn = screen.getByRole('button', { name: /Verifikasi Tiket/i });

    await user.type(input, 'TIX-CANC-0001');
    await user.click(submitBtn);

    const cancelledBanner = await screen.findByTestId('checkin-result-banner');
    expect(cancelledBanner).toHaveAttribute('data-checkin-status', 'CANCELLED');
    expect(cancelledBanner).toHaveTextContent(/Dibatalkan/i);
    expect(cancelledBanner).toHaveTextContent('Andi Wijaya');

    await user.type(input, 'TIX-FAKE-0000');
    await user.click(submitBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    const invalidBanner = await screen.findByTestId('checkin-result-banner');
    expect(invalidBanner).toHaveAttribute('data-checkin-status', 'INVALID');
    expect(invalidBanner).toHaveTextContent(/Tiket Tidak Valid/i);
    expect(invalidBanner).toHaveTextContent('Tiket tidak ditemukan');
  });

  it('keeps QR reader container non-hidden with w-full when idle and prevents concurrent double-submit on manual verification', async () => {
    const user = userEvent.setup();
    let resolveFetch!: (value: Response) => void;
    const pendingResponse = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(pendingResponse);

    const { container } = render(<QrScanner eventId={eventId} />);

    const readerEl = container.querySelector('[id^="tixflow-qr-reader-"]');
    expect(readerEl).not.toBeNull();
    expect(readerEl).not.toHaveClass('hidden');
    expect(readerEl).toHaveClass('w-full', 'h-0', 'overflow-hidden');

    const input = screen.getByLabelText(/Kode Tiket Manual/i);
    await user.type(input, 'TIX-FAST-0001{enter}');
    await user.keyboard('{enter}');

    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolveFetch(
      jsonResponse(
        {
          status: 'SUCCESS',
          ticket: {
            id: 'ticket-4',
            ticketCode: 'TIX-FAST-0001',
            ownerName: 'Dina Lestari',
            ownerEmail: 'dina@tixflow.local',
            tierName: 'VIP Seated',
            seatLabel: 'A-01',
            checkedInAt: '2027-02-14T11:35:00.000Z',
          },
        },
        200,
      ),
    );

    const banner = await screen.findByTestId('checkin-result-banner');
    expect(banner).toHaveAttribute('data-checkin-status', 'SUCCESS');
  });
});
