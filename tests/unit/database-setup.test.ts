// The integration tests' setup drops roles, so it must never reach a server that
// is not local: acceptance test 37 of docs/specs/1.3.md.
import { Socket } from "node:net";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { TestProject } from "vitest/node";
import setup from "../setup/database";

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

const HOST = "db.example.com";

describe("the database setup", () => {
  it.each([
    ["another host", `postgresql://u:p@${HOST}:5432/db`],
    ["a local name as the user", `postgresql://localhost@${HOST}/db`],
    ["a local name in the host", `postgresql://u:p@localhost.${HOST}/db`],
    ["?host= after localhost", `postgresql://u:p@localhost/db?host=${HOST}`],
    ["?host= after 127.0.0.1", `postgresql://u:p@127.0.0.1/db?host=${HOST}`],
    ["a malformed string", "postgresql://u:p@localhost:99999999/db"],
    ["no URL at all", "localhost"],
    ["an empty string", ""],
    ["no variable", undefined],
  ])("37: given %s, does nothing", async (_, databaseUrl) => {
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
});
