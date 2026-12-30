// Browser tests against a production build. Not part of `pnpm check`.
// First run on a machine: pnpm exec playwright install chromium
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = "3100";
const BASE_URL = `http://localhost:${PORT}`;

// Makes the test database and starts the fake OAuth server (docs/specs/1.4.md,
// Part B, which adds the file). Playwright runs it after the app has started and
// before the first test, so the app may not need the database to start. Not
// import.meta.url: Playwright loads this repository's files as CommonJS.
const SETUP = path.join(__dirname, "tests/setup/e2e.ts");

// What the app gets for sign-in. The setup reads the same values from
// config.webServer.env and makes a database and a server that match them. No test
// may read them: each worker loads this file again and gets other random values.
function signInEnv() {
  // The database of compose.yaml, as in vitest.config.ts. In process.env, because
  // the setup runs in this process and connects with it.
  process.env.DATABASE_URL ??=
    "postgresql://postgres:local-only-password@127.0.0.1:54329/postgres";
  // Not new URL(): its error shows a malformed string whole. The setup refuses
  // every server that is not local.
  const host = URL.parse(process.env.DATABASE_URL)?.host;
  const random = () => randomBytes(32).toString("hex");
  return {
    // The app would inherit the superuser's, which skips row-level security.
    DATABASE_URL: "",
    AUTH_DATABASE_URL: `postgresql://app_auth:${random()}@${host}/roles_test`,
    BETTER_AUTH_SECRET: random(),
    TEST_OAUTH_URL: "http://localhost:3101",
  };
}

const hasSetup = existsSync(SETUP);

export default defineConfig({
  testDir: "tests/e2e",
  // CI uploads the HTML report, playwright-report/, when a test fails.
  reporter: process.env.CI ? [["dot"], ["html"]] : "list",
  use: { baseURL: BASE_URL },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  globalSetup: hasSetup ? SETUP : undefined,
  webServer: {
    command: "pnpm build && pnpm start",
    url: `${BASE_URL}/api/health`,
    // These win over .env.local, which Next.js would otherwise supply.
    env: { APP_URL: BASE_URL, PORT, ...(hasSetup ? signInEnv() : {}) },
    // A server from an earlier run has that run's password and secret.
    reuseExistingServer: !process.env.CI && !hasSetup,
    timeout: 180_000, // the build runs first
  },
});
