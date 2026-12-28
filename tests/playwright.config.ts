import { defineConfig, devices } from '@playwright/test';

const channel = process.env.PW_CHANNEL; // e.g. "chrome" when Playwright's own Chromium is unavailable
const isWin = process.platform === 'win32';

// CI runs the suite in parts, each on its own runner (.github/workflows/ci.yml). The table specs play whole hands and
// take a third of the time, so they are a part of their own: E2E_PART=tables runs only them, E2E_PART=rest everything
// else. Unset, as on a developer's machine: everything.
const part = process.env.E2E_PART ?? '';
if (!['', 'tables', 'rest'].includes(part)) throw new Error(`E2E_PART must be "tables" or "rest", not "${part}"`);
const otherPart = part === 'tables' ? [/[\\/](?!table-)[^\\/]+\.spec\.ts$/] : part === 'rest' ? [/[\\/]table-[^\\/]+\.spec\.ts$/] : [];

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../playwright-report' }]],
  use: {
    baseURL: 'http://127.0.0.1:8798',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(channel ? { channel } : {}),
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) }, testIgnore: [/mobile\.spec\.ts/, ...otherPart] },
    { name: 'mobile', use: { ...devices['Pixel 7'], ...(channel ? { channel } : {}) }, testMatch: /mobile\.spec\.ts/, testIgnore: otherPart },
  ],
  webServer: [
    {
      command: `pnpm --filter @jc/web build && pnpm --filter @jc/admin build && node tests/e2e/server.mjs`,
      cwd: '..',
      url: 'http://127.0.0.1:8798/api/health',
      timeout: 180_000,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `node ${isWin ? 'node_modules/vite/bin/vite.js' : 'node_modules/vite/bin/vite.js'} preview --port 5174 --strictPort`,
      cwd: '../apps/admin',
      env: { JC_API_ORIGIN: 'http://127.0.0.1:8798' },
      url: 'http://localhost:5174',
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
