import { getSlowMo, isHeadless } from '../scripts/browser-launch.cjs';
import { defineConfig } from '@playwright/test';

const slowMo = getSlowMo();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  reporter: process.env.ASL_BROWSER_VERBOSE === '1'
    ? [['../scripts/browser-playwright-reporter.mjs'], ['list', { printSteps: true }]]
    : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    channel: 'chromium',
    headless: isHeadless(),
    ...(slowMo > 0 ? { launchOptions: { slowMo } } : {}),
  },
  webServer: {
    command: process.env.PLAYWRIGHT_PREVIEW === '1' ? 'npm run preview' : 'npm run dev',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
