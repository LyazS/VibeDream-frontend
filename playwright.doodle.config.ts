import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './test/browser',
  testMatch: 'agent-doodle.spec.ts',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: process.env.PLAYWRIGHT_CHANNEL,
    baseURL: 'http://127.0.0.1:5192',
    locale: 'zh-CN',
    viewport: { width: 1360, height: 850 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5192 --strictPort',
    url: 'http://127.0.0.1:5192',
    env: {
      VITE_FILE_SYSTEM_ADAPTER: 'opfs',
      VITE_OPFS_WORKSPACE_ID: 'automation',
      VITE_API_BASE_URL: '',
      VITE_API_CAPABILITIES: 'account,agent',
    },
  },
})
