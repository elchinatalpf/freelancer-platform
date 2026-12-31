// The setups of the integration and e2e tests drop roles, so they must never
// reach a server that is not local: acceptance test 37 of docs/specs/1.3.md and
// 49 of docs/specs/1.4.md.
import { Socket } from "node:net";
import type { FullConfig } from "@playwright/test";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { TestProject } from "vitest/node";
import setup from "../setup/database";
import e2eSetup from "../setup/e2e";

// Every connection pg opens starts here. The stand-in fails it as a network
// error would, so no test can reach a server, even if the setup were wrong.
function spyOnConnections() {
  const connect = vi.spyOn(Socket.prototype, "connect");
  connect.mockImplementation(function (this: Socket) {
    process.nextTick(() =>
      this.emit("error", new Error("a connection was opened")),
    );
    return this;
  });
  onTestFinished(() => connect.mockRestore());
  return connect;
}

function run(databaseUrl: string | undefined) {
  const provide = vi.fn();
  const project = {
    config: { env: { DATABASE_URL: databaseUrl } },
    provide,
  } as unknown as TestProject;
  return { provide, done: setup(project) };
}

// What Playwright hands to e2e.ts: the app's environment, and DATABASE_URL in
// the process.
function runE2e(databaseUrl: string | undefined) {
  vi.stubEnv("DATABASE_URL", databaseUrl); // undefined removes the variable
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  return e2eSetup({
    webServer: {
      env: {
        AUTH_DATABASE_URL:
          "postgresql://app_auth:app-password@localhost/roles_test",
        TEST_OAUTH_URL: "http://localhost:3101",
      },
    },
  } as unknown as FullConfig);
}

const HOST = "db.example.com";

// Each of these is no local server.
const NOT_LOCAL: [string, string | undefined][] = [
  ["another host", `postgresql://u:p@${HOST}:5432/db`],
  ["a local name as the user", `postgresql://localhost@${HOST}/db`],
  ["a local name in the host", `postgresql://u:p@localhost.${HOST}/db`],
  ["?host= after localhost", `postgresql://u:p@localhost/db?host=${HOST}`],
  ["?host= after 127.0.0.1", `postgresql://u:p@127.0.0.1/db?host=${HOST}`],
  ["a malformed string", "postgresql://u:p@localhost:99999999/db"],
  ["no URL at all", "localhost"],
  ["an empty string", ""],
  ["no variable", undefined],
];

describe("the database setup", () => {
  it.each(NOT_LOCAL)("37: given %s, does nothing", async (_, databaseUrl) => {
    const connect = spyOnConnections();
    const { provide, done } = run(databaseUrl);

    await expect(done).resolves.toBeUndefined();

    expect(provide).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(["localhost", "127.0.0.1"])(
    "37: control, given %s it does connect",
    async (host) => {
      const connect = spyOnConnections();
      const { done } = run(`postgresql://u:p@${host}:54329/db`);

      await expect(done).rejects.toThrow("a connection was opened");
      expect(connect).toHaveBeenCalled();
    },
  );

  it.each(NOT_LOCAL)(
    "49: given %s, the e2e setup throws without a connection",
    async (_, databaseUrl) => {
      const connect = spyOnConnections();

      const error = await runE2e(databaseUrl).then(
        () => undefined,
        (reason: Error) => reason,
      );

      // The whole message, which is fixed, so it cannot hold the value.
      expect(error?.message).toBe(
        "No test database: DATABASE_URL must name localhost or 127.0.0.1, without a query string.",
      );
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it.each(["localhost", "127.0.0.1"])(
    "49: control, given %s the e2e setup does connect",
    async (host) => {
      const connect = spyOnConnections();

      await expect(runE2e(`postgresql://u:p@${host}:54329/db`)).rejects.toThrow(
        "a connection was opened",
      );
      expect(connect).toHaveBeenCalled();
    },
  );
});
