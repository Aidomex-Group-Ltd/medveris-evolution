import { defineConfig, devices } from "@playwright/test";
import { loadE2eEnv } from "./tests/e2e/env.js";

// Playwright loads this config for every invocation, including `--list` test discovery, which never
// starts the web/API servers or opens a database connection. Only a real run needs E2E secrets and a
// statically verified local *_test database, so discovery loads what it can without enforcing them.
// `--list` is Playwright's only report-only command; all other runs execute tests.
const discoveryOnly = process.argv.includes("--list");

await loadE2eEnv(process.cwd(), process.env, { validate: !discoveryOnly });

const e2eApiPort = process.env.API_PORT ?? "18787";
const e2eWebPort = process.env.E2E_WEB_PORT ?? "5174";
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${e2eWebPort}`;
const isCI = !!process.env.CI;

process.env.API_PORT = e2eApiPort;
process.env.E2E_WEB_PORT = e2eWebPort;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: isCI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // The production build is served by default: the dev server compiles each lazy page on first visit,
    // which under load left pages on "Loading workspace…" past the expect timeout. E2E_DEV_SERVER=1
    // runs against the dev server instead, for iterating on a spec.
    command: process.env.E2E_DEV_SERVER === "1" ? "npm run dev" : "npm run e2e:serve",
    // Wait on the API through the web proxy: the preview server is up long before the API finishes
    // booting, and the first sign-in then failed with a server error.
    url: `${baseURL}/api/v1/health/live`,
    reuseExistingServer: !isCI,
    timeout: 300_000,
    env: {
      ...process.env,
      APP_ENV: "test",
      PORT: e2eApiPort,
      API_PORT: e2eApiPort,
      E2E_WEB_PORT: e2eWebPort,
      PLAYWRIGHT_TEST: "1",
      VITE_API_BASE_URL: "",
      // Test-only: enables the local dev TOTP code endpoint for E2E sign-in flows.
      DEV_SHOW_TOTP_SECRETS: "true",
      // Video consultations run against the sandbox adapter (public Jitsi room names). Journey N
      // intercepts the Jitsi origin, so no test ever reaches the public server.
      FEATURE_TELEMEDICINE: "true",
      TELEMEDICINE_MODE: "sandbox",
    },
  },
});
