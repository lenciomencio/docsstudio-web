import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173/', acceptDownloads: true, serviceWorkers: 'allow', locale: 'sr-Latn-RS' },
  webServer: [
    { command: 'npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173/', reuseExistingServer: true, timeout: 60_000 },
    { command: 'npx vite preview --outDir dist-android --port 4174 --strictPort', url: 'http://localhost:4174/', reuseExistingServer: true, timeout: 60_000 },
  ],
  projects: [
    { name: 'iphone12-chromium', use: { ...devices['iPhone 12'], browserName: 'chromium' } },
  ],
});
