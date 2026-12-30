// Where the two Server Actions of sign-in send the visitor (docs/specs/1.4.md).
// e2e runs them in the built app; this shows the failures, which it cannot make.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signIn, signOut } from "@/features/auth/actions";

const auth = vi.hoisted(() => ({
  providers: ["test"],
  startSignIn: vi.fn<(provider: string) => Promise<string>>(),
  endSession: vi.fn<(headers: Headers) => Promise<void>>(),
}));
vi.mock("@/server/auth", () => ({ auth }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// Like the real one, it works by throwing.
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect to ${url}`);
  },
}));

const PROVIDER = "http://localhost:3101/authorize?state=abc";
const FAILED = "redirect to /sign-in?error=unexpected";

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

beforeEach(() => {
  auth.startSignIn.mockReset().mockResolvedValue(PROVIDER);
  auth.endSession.mockReset().mockResolvedValue();
});

describe("the sign-in action", () => {
  it("goes to the provider's address, whatever else the form holds", async () => {
    const data = form({
      provider: "test",
      callbackURL: "https://evil.example",
    });

    await expect(signIn(data)).rejects.toThrow(`redirect to ${PROVIDER}`);
    expect(auth.startSignIn).toHaveBeenCalledExactlyOnceWith("test");
  });

  it.each<[string, Record<string, string>]>([
    ["an unknown provider", { provider: "github" }],
    ["no provider", {}],
  ])("refuses %s", async (_, fields) => {
    await expect(signIn(form(fields))).rejects.toThrow(FAILED);
    expect(auth.startSignIn).not.toHaveBeenCalled();
  });

  it("says that it failed when the sign-in cannot start", async () => {
    auth.startSignIn.mockRejectedValue(new Error("no database"));

    await expect(signIn(form({ provider: "test" }))).rejects.toThrow(FAILED);
  });
});

describe("the sign-out action", () => {
  it("ends the session and goes to /sign-in", async () => {
    await expect(signOut()).rejects.toThrow(/^redirect to \/sign-in$/);
    expect(auth.endSession).toHaveBeenCalledOnce();
  });

  it("does not claim success when the session could not be ended", async () => {
    auth.endSession.mockRejectedValue(new Error("Sign-out failed."));

    await expect(signOut()).rejects.toThrow(FAILED);
  });
});
