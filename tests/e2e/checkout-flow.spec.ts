import { expect, test } from '@playwright/test';

test('complete hybrid checkout, simulator webhook idempotency, e-ticket QR, and anti-replay check-in flow', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // 1. Open catalog and sign in as an ephemeral Demo Buyer
  await page.goto('/');
  await page.locator('header').getByRole('button', { name: 'Demo Buyer' }).click();
  await expect(page.locator('header').getByRole('link', { name: 'Tiket Saya' })).toBeVisible();

  // 2. Open the seeded HYBRID concert event, select 1 available seat + 1 standing quota ticket
  await page.getByRole('link', { name: /Aurora Symphony Night/i }).first().click();
  await expect(page).toHaveURL(/\/events\/aurora-symphony-night-2027/);
  await expect(page.getByRole('heading', { name: 'Aurora Symphony Night' })).toBeVisible();

  const firstAvailableSeat = page.locator('button[data-seat-status="AVAILABLE"]').first();
  await expect(firstAvailableSeat).toBeVisible();
  await firstAvailableSeat.click();
  await expect(page.locator('button[data-seat-status="SELECTED"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Tambah tiket Festival Standing' }).click();
  await expect(page.getByText('2 / 4 tiket')).toBeVisible();

  await page.getByRole('button', { name: 'Lanjut ke Checkout' }).click();
  await expect(page).toHaveURL(/\/checkout\/[0-9a-f-]+$/i);
  await expect(page.getByText('Sisa waktu')).toBeVisible();
  await expect(page.getByText(/\b\d{2}:\d{2}\b/)).toBeVisible();

  // 3. Submit contact info and proceed to Payment Simulator
  await page.locator('#checkout-contact-name').fill('Budi Santoso');
  await page.locator('#checkout-contact-email').fill('budi.e2e@tixflow.local');
  await page.getByRole('button', { name: 'Bayar Sekarang' }).click();

  await expect(page).toHaveURL(/\/mock-pay\/SIM-TF-/i);
  await expect(page.getByRole('heading', { name: 'Payment Simulator' })).toBeVisible();

  // 4. Simulate payment success, then trigger duplicate webhook to verify idempotency
  await page.getByRole('button', { name: 'Simulate Success' }).click();
  await expect(page.getByText('Pesanan Lunas & E-Ticket Diterbitkan')).toBeVisible();
  await expect(page.getByText('PAID', { exact: true }).first()).toBeVisible();

  const webhookLog = page.getByRole('region', { name: 'Log respons webhook' });
  await expect(webhookLog.getByText('HTTP 200')).toHaveCount(1);
  await expect(webhookLog.getByText('idempotent: false')).toBeVisible();

  await page.getByRole('button', { name: 'Trigger Duplicate Webhook' }).click();
  await expect(webhookLog.getByText('HTTP 200')).toHaveCount(2);
  await expect(webhookLog.getByText('idempotent: true')).toBeVisible();
  await expect(webhookLog.getByText('DUPLICATE')).toBeVisible();

  // 5. Navigate to My Tickets and confirm 2 signed QR e-tickets are rendered
  await page.getByRole('link', { name: 'Lihat E-Ticket Saya' }).click();
  await expect(page).toHaveURL(/\/tickets/);

  const ticketCards = page.locator('article[aria-label^="E-Ticket TIX-"]');
  await expect(ticketCards).toHaveCount(2);

  const qrImages = page.locator('img[alt^="QR Code tiket TIX-"]');
  await expect(qrImages).toHaveCount(2);
  for (let i = 0; i < 2; i += 1) {
    await expect(qrImages.nth(i)).toHaveAttribute('src', /^data:image\/png;base64,/);
  }

  const firstAriaLabel = await ticketCards.first().getAttribute('aria-label');
  const codeMatch = firstAriaLabel?.match(/TIX-[A-Z0-9]{4}-[A-Z0-9]{4}/);
  expect(codeMatch).not.toBeNull();
  const ticketCode = codeMatch![0];

  // 6. Log out, sign in as Demo Organizer, open QR Gate Scanner, test SUCCESS then ALREADY_USED
  await page.locator('header').getByRole('button', { name: 'Keluar' }).click();
  await expect(page.locator('header').getByRole('button', { name: 'Demo Organizer' })).toBeVisible();

  await page.locator('header').getByRole('button', { name: 'Demo Organizer' }).click();
  const organizerLink = page.locator('header').getByRole('link', { name: 'Dashboard EO' });
  await expect(organizerLink).toBeVisible();
  await organizerLink.click();

  await expect(page).toHaveURL(/\/organizer$/);
  const auroraCard = page.locator('article').filter({ hasText: 'Aurora Symphony Night' }).first();
  await expect(auroraCard).toBeVisible();
  await auroraCard.getByRole('link', { name: 'QR Scanner' }).click();

  await expect(page).toHaveURL(/\/organizer\/events\/[0-9a-f-]+\/checkin$/i);
  await expect(page.getByRole('heading', { name: 'QR Gate Scanner' })).toBeVisible();

  const manualInput = page.locator('#manual-ticket-code');
  const verifyButton = page.getByRole('button', { name: 'Verifikasi Tiket' });
  const banner = page.getByTestId('checkin-result-banner');

  await manualInput.fill(ticketCode);
  await verifyButton.click();
  await expect(banner).toHaveAttribute('data-checkin-status', 'SUCCESS');
  await expect(banner).toContainText('Check-in Berhasil');
  await expect(banner).toContainText(ticketCode);
  await expect(banner).toHaveClass(/bg-success-bg/);

  await manualInput.fill(ticketCode);
  await verifyButton.click();
  await expect(banner).toHaveAttribute('data-checkin-status', 'ALREADY_USED');
  await expect(banner).toContainText('Tiket Sudah Digunakan');
  await expect(banner).toContainText(ticketCode);
  await expect(banner).toHaveClass(/bg-warn-bg/);

  expect(pageErrors).toEqual([]);
});
