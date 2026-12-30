// src/env.ts: a bad value stops the app at boot, and each value that Vercel and
// local runs use is accepted (docs/specs/0.7.md; tests 46 and 47 of
// docs/specs/1.4.md).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The module validates when first imported, so each test imports it afresh.
beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const SIGN_IN = [
  "AUTH_DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "TEST_OAUTH_URL",
] as const;
type SignIn = Partial<Record<(typeof SIGN_IN)[number], string>>;

function importEnv(appUrl: string | undefined, signIn: SignIn = {}) {
  vi.stubEnv("APP_URL", appUrl); // undefined removes the variable
  for (const name of SIGN_IN) {
    vi.stubEnv(name, signIn[name]);
  }
  return import("@/env");
}

const HEADING = "Invalid environment variables (see .env.example):";
const DATABASE = "postgresql://app_auth:auth-password@localhost:5432/db";
const SECRET = "s".repeat(32);
const BOTH = { AUTH_DATABASE_URL: DATABASE, BETTER_AUTH_SECRET: SECRET };

// The message of the import's error, which must name the variable and must not
// hold any of the values.
async function refusal(
  appUrl: string,
  signIn: SignIn,
  name: string,
): Promise<void> {
  const error = await importEnv(appUrl, signIn).then(
    () => undefined,
    (reason: Error) => reason,
  );

  expect(error?.message).toContain(HEADING);
  expect(error?.message).toContain(`- ${name}: `);
  for (const value of [appUrl, ...Object.values(signIn)]) {
    if (value) {
      expect(error?.message).not.toContain(value);
    }
  }
}

describe("APP_URL", () => {
  it.each([
    ["unset", undefined, "Invalid input: expected string, received undefined"],
    ["empty", "", "Invalid URL"],
    [
      "a host without a scheme",
      "freelancer-platform-rouge.vercel.app",
      "Invalid URL",
    ],
  ])("stops the import when it is %s", async (_, value, reason) => {
    await expect(importEnv(value)).rejects.toThrow(
      `Invalid environment variables (see .env.example):\n  - APP_URL: ${reason}`,
    );
  });

  it.each([
    "https://freelancer-platform-rouge.vercel.app", // Production
    "https://preview.invalid", // Preview
    "http://localhost:3000", // Development
  ])("accepts %s", async (value) => {
    await expect(importEnv(value)).resolves.toHaveProperty("env", {
      APP_URL: value,
    });
  });

  it.each([
    "http://localhost:3000",
    "https://example.com",
    "http://127.0.0.1:3000",
  ])("46: accepts the origin %s", async (value) => {
    await expect(importEnv(value)).resolves.toHaveProperty(
      "env.APP_URL",
      value,
    );
  });

  it.each([
    ["a trailing slash", "https://app.example.com/"],
    ["a path", "https://app.example.com/dashboard"],
    ["a query", "https://app.example.com?a=1"],
    ["a user in the URL", "https://someone@app.example.com"],
    ["a login", "https://someone:hunter2@app.example.com"],
    ["another scheme", "ftp://app.example.com"],
    ["a scheme that only looks right", "localhost:3000"],
  ])("46: refuses %s", async (_, value) => {
    await refusal(value, {}, "APP_URL");
  });
});

describe("sign-in's variables", () => {
  const APP = "http://localhost:3000";

  it("47: accepts neither", async () => {
    await expect(importEnv(APP)).resolves.toHaveProperty("env", {
      APP_URL: APP,
    });
  });

  it.each([DATABASE, "postgres://app_auth:pw@db.example.com/db"])(
    "47: accepts both, with %s",
    async (url) => {
      const signIn = { AUTH_DATABASE_URL: url, BETTER_AUTH_SECRET: SECRET };

      await expect(importEnv(APP, signIn)).resolves.toHaveProperty("env", {
        APP_URL: APP,
        ...signIn,
      });
    },
  );

  it.each<[string, SignIn, string]>([
    [
      "the database alone",
      { AUTH_DATABASE_URL: DATABASE },
      "BETTER_AUTH_SECRET",
    ],
    ["the secret alone", { BETTER_AUTH_SECRET: SECRET }, "AUTH_DATABASE_URL"],
    [
      "an empty database URL",
      { AUTH_DATABASE_URL: "", BETTER_AUTH_SECRET: SECRET },
      "AUTH_DATABASE_URL",
    ],
    [
      "an empty secret",
      { AUTH_DATABASE_URL: DATABASE, BETTER_AUTH_SECRET: "" },
      "BETTER_AUTH_SECRET",
    ],
    [
      "both empty",
      { AUTH_DATABASE_URL: "", BETTER_AUTH_SECRET: "" },
      "AUTH_DATABASE_URL",
    ],
    [
      "a secret of 31 characters",
      { ...BOTH, BETTER_AUTH_SECRET: "s".repeat(31) },
      "BETTER_AUTH_SECRET",
    ],
    [
      "a database URL that is not Postgres's",
      { ...BOTH, AUTH_DATABASE_URL: "mysql://u:pw@localhost/db" },
      "AUTH_DATABASE_URL",
    ],
    [
      "no URL at all",
      { ...BOTH, AUTH_DATABASE_URL: "auth-password" },
      "AUTH_DATABASE_URL",
    ],
  ])("47: refuses %s", async (_, signIn, name) => {
    await refusal(APP, signIn, name);
  });

  const test = (url: string) => ({ ...BOTH, TEST_OAUTH_URL: url });

  it("47: accepts the test provider when both hosts are localhost", async () => {
    await expect(
      importEnv(APP, test("http://localhost:3101")),
    ).resolves.toHaveProperty("env.TEST_OAUTH_URL", "http://localhost:3101");
  });

  it.each<[string, string, SignIn]>([
    ["the provider on 127.0.0.1", APP, test("http://127.0.0.1:3101")],
    [
      "the provider on localhost.example.com",
      APP,
      test("http://localhost.example.com"),
    ],
    [
      "the app on 127.0.0.1",
      "http://127.0.0.1:3000",
      test("http://localhost:3101"),
    ],
    [
      "the app on another host",
      "https://app.example.com",
      test("http://localhost:3101"),
    ],
    ["sign-in off", APP, { TEST_OAUTH_URL: "http://localhost:3101" }],
    ["a path", APP, test("http://localhost:3101/oauth")],
    ["an empty value", APP, test("")],
  ])("47: refuses the test provider with %s", async (_, appUrl, signIn) => {
    await refusal(appUrl, signIn, "TEST_OAUTH_URL");
  });
});
