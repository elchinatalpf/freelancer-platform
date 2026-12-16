// Phase 0 red team: the only Route Handler, /api/health. ADR 4 lists it as public
// and read-only, so it may answer without a session, but it must expose nothing
// and must not be cached.
import { describe, expect, it, vi } from "vitest";

// connection() needs a request scope that a plain test does not have. It only
// marks the handler as dynamic, so a stand-in keeps the response the same.
vi.mock("next/server", () => ({ connection: async () => {} }));

describe("/api/health", () => {
  it("the health route answers GET only, with exactly {status:\"ok\"} and Cache-Control: no-store (holds)", async () => {
    const route = await import("@/app/api/health/route");
    // No POST, PUT, PATCH or DELETE, so there is nothing to write through.
    expect(Object.keys(route).sort()).toEqual(["GET"]);
    const response = await route.GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toStrictEqual({ status: "ok" });
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
