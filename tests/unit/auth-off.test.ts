// With neither AUTH_DATABASE_URL nor BETTER_AUTH_SECRET, sign-in is off, as in
// production and previews until step 1.8: acceptance test 50 of
// docs/specs/1.4.md.
//
// The route file only re-exports src/server/auth/handlers: no import path may
// hold the brackets of its folder's name. So these tests call that module, and
// one of them reads the route file.
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// next/headers works only inside a request. A visitor who kept a session cookie.
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ cookie: "__Host-app.session_token=old.signature" }),
}));

beforeEach(() => {
  for (const name of [
    "AUTH_DATABASE_URL",
    "BETTER_AUTH_SECRET",
    "TEST_OAUTH_URL",
  ]) {
    vi.stubEnv(name, undefined);
  }
  vi.resetModules();
  // Every connection pg opens starts here.
  vi.spyOn(Socket.prototype, "connect").mockImplementation(function () {
    throw new Error("a connection was opened");
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const METHODS = [
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
] as const;

describe("sign-in that is off", () => {
  it("50: getSession() is null, without a connection", async () => {
    const { getSession } = await import("@/server/auth");

    await expect(getSession()).resolves.toBeNull();
    expect(Socket.prototype.connect).not.toHaveBeenCalled();
  });

  it("50: the route exports these seven methods, and nothing else", async () => {
    const code = readFileSync("src/app/api/auth/[...all]/route.ts", "utf8")
      .replace(/^\/\/.*$/gm, "")
      .replace(/\s+/g, " ")
      .trim();
    const handlers = await import("@/server/auth/handlers");

    expect(code).toBe(
      `export { ${METHODS.join(", ")}, } from "@/server/auth/handlers";`,
    );
    expect(Object.keys(handlers).sort()).toEqual([...METHODS]);
  });

  it.each(METHODS)("50: %s answers 404 with problem+json", async (method) => {
    const route = await import("@/server/auth/handlers");

    for (const path of [
      "/api/auth/callback/test",
      "/api/auth/error",
      "/api/auth/get-session",
    ]) {
      const response = await route[method](
        new Request(`http://dummy.invalid${path}`, { method }),
      );

      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type"), path).toBe(
        "application/problem+json",
      );
      expect(await response.json(), path).toMatchObject({
        type: "about:blank",
        title: "Not Found",
        status: 404,
        instance: path,
      });
    }
    expect(Socket.prototype.connect).not.toHaveBeenCalled();
  });
});
