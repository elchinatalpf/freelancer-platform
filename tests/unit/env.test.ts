// src/env.ts: a bad APP_URL stops the app at boot, and each value that Vercel and
// local runs use is accepted (docs/specs/0.7.md).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The module validates when first imported, so each test imports it afresh.
beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function importEnv(appUrl: string | undefined) {
  vi.stubEnv("APP_URL", appUrl); // undefined removes the variable
  return import("@/env");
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
});
