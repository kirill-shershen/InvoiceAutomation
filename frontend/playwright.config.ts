import { defineConfig } from "@playwright/test";

// The API is mocked per test (page.route), so only the Vite dev server runs.
export default defineConfig({
  testDir: "e2e",
  use: {
    baseURL: "http://localhost:5174",
    channel: process.env.PW_CHANNEL ?? "chrome",
    trace: { mode: "on", screenshots: true, snapshots: { dom: true, screen: true } } as never,
  },
  webServer: { command: "npx vite --port 5174 --strictPort", url: "http://localhost:5174", reuseExistingServer: true },
});
