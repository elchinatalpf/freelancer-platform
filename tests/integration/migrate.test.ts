// `pnpm db:migrate`, the command the owner runs on Neon: acceptance test 35 of
// docs/specs/1.3.md. tests/setup/database.ts has applied the migrations once.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { createPool } from "@/server/db/pool";
import { databaseLogins } from "../setup/database";

const logins = databaseLogins();
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SUCCESS = "Migrations applied: the database is up to date.";

// Each run starts pnpm and Node.
const TIMEOUT = { timeout: 30_000 };

async function migrate(connectionString: string | undefined) {
  // An undefined value leaves the variable out.
  const env = { ...process.env, MIGRATION_DATABASE_URL: connectionString };
  try {
    const { stdout, stderr } = await promisify(execFile)(
      "pnpm",
      ["db:migrate"],
      { cwd: ROOT, env },
    );
    return { exit: 0, output: stdout + stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { exit: failed.code, output: failed.stdout + failed.stderr };
  }
}

function expectNoSecret(output: string, connectionString: string) {
  const password = /:([^:@/]+)@/.exec(connectionString)![1];
  expect(output).not.toContain(password);
  expect(output).not.toContain(connectionString);
}

async function appliedMigrations() {
  const pool = createPool(logins.app_owner, { max: 1 });
  onTestFinished(() => pool.end());
  const { rows } = await pool.query(
    "select count(*)::int as count from app.__drizzle_migrations",
  );
  return rows[0].count as number;
}

describe("pnpm db:migrate", TIMEOUT, () => {
  it("35: a second run as app_owner changes nothing", async () => {
    const before = await appliedMigrations();

    const { exit, output } = await migrate(logins.app_owner);

    expect(output).toContain(SUCCESS);
    expect(exit).toBe(0);
    expect(before).toBeGreaterThan(0);
    expect(await appliedMigrations()).toBe(before);
    expectNoSecret(output, logins.app_owner);
  });

  it("35: as app_runtime it fails with 42501", async () => {
    const { exit, output } = await migrate(logins.app_runtime);

    expect(exit).toBe(1);
    expect(output).toContain("Migration failed: 42501 ");
    expectNoSecret(output, logins.app_runtime);
  });

  it("35: a wrong password fails", async () => {
    const url = new URL(logins.app_owner);
    url.password = "not-the-password-4f1c";

    const { exit, output } = await migrate(url.href);

    expect(exit).toBe(1);
    expect(output).toContain("Migration failed: 28P01 ");
    expectNoSecret(output, url.href);
  });

  it("35: a malformed connection string fails", async () => {
    // A port that cannot exist, so the client's constructor throws.
    const malformed =
      "postgresql://app_owner:secret-9b2e@localhost:99999999/roles_test";

    const { exit, output } = await migrate(malformed);

    expect(exit).toBe(1);
    expect(output).toContain("Migration failed: ERR_INVALID_URL ");
    expectNoSecret(output, malformed);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
  ])("35: with the variable %s it names it", async (_, value) => {
    const { exit, output } = await migrate(value);

    expect(exit).toBe(1);
    expect(output).toContain("set MIGRATION_DATABASE_URL");
    expect(output).not.toContain("Migration failed");
  });
});
