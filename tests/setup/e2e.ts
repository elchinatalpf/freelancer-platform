// Playwright's globalSetup (playwright.config.ts): a fresh database and the fake
// OAuth server, matching what the app under test was given. It runs after the app
// has started and before the first test.
import type { FullConfig } from "@playwright/test";
import { makeDatabase } from "./make-database";
import { startOAuthServer } from "./oauth-server";

export default async function setup(config: FullConfig) {
  // Only this file may read these: each worker loads the config again and gets
  // other random values.
  const env = config.webServer?.env ?? {};
  const password = URL.parse(env.AUTH_DATABASE_URL ?? "")?.password;
  const port = URL.parse(env.TEST_OAUTH_URL ?? "")?.port;
  if (!password || !port) {
    throw new Error(
      "The app under test has no AUTH_DATABASE_URL or TEST_OAUTH_URL.",
    );
  }

  const logins = await makeDatabase(process.env.DATABASE_URL ?? "", {
    app_auth: password,
  });
  if (!logins) {
    // Not the value: it holds a password.
    throw new Error(
      "No test database: DATABASE_URL must name localhost or 127.0.0.1, without a query string.",
    );
  }

  const server = await startOAuthServer(Number(port));
  return server.stop;
}
