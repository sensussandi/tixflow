import { defineConfig, devices } from '@playwright/test';

const API_PORT = process.env.PLAYWRIGHT_API_PORT ?? '4000';
const WEB_PORT = process.env.PLAYWRIGHT_WEB_PORT ?? '3000';
const API_URL = process.env.PLAYWRIGHT_API_URL ?? `http://localhost:${API_PORT}`;
const WEB_URL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${WEB_PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @tixflow/api build && pnpm --filter @tixflow/api start',
      url: `${API_URL}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        NODE_ENV: 'development',
        PORT: API_PORT,
        WEB_ORIGIN: WEB_URL,
        ENABLE_DEMO_AUTH: 'true',
        PAYMENT_PROVIDER: 'simulator',
      },
    },
    {
      command: `pnpm --filter @tixflow/web exec next start --port ${WEB_PORT}`,
      url: WEB_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        NEXT_PUBLIC_API_URL: API_URL,
      },
    },
  ],
});
