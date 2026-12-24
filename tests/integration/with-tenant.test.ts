// withTenant on a real Postgres: acceptance tests 3 to 7 and 10 of
// docs/specs/1.1.md. CI's integration job provides the database.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createPool } from "@/server/db/pool";
import {
  createWithTenant,
  type TenantTransaction,
} from "@/server/db/with-tenant";

const databaseUrl = process.env.DATABASE_URL;
// Test 8: thrown, not skipped, so a run without a database cannot go green.
if (!databaseUrl) {
  throw new Error(
    "DATABASE_URL must name a Postgres database for these tests.",
  );
}

// "Gone" means null or "": Postgres answers null until a connection first uses
// the setting, and "" afterwards.
const READ_SESSION =
  "select current_setting('app.tenant_id', true) as tenant, pg_backend_pid() as pid";

type Session = { tenant: string | null; pid: number };

// Each test gets a pool of its own, ended when the test finishes.
function makePool(max: number) {
  const pool = createPool(databaseUrl!, { max });
  onTestFinished(() => pool.end());
  return pool;
}

async function readFromPool(pool: ReturnType<typeof createPool>) {
  return (await pool.query<Session>(READ_SESSION)).rows[0];
}

async function readFromTx(tx: TenantTransaction) {
  return (await tx.execute<Session>(READ_SESSION)).rows[0];
}

describe("withTenant", () => {
  it("3: the tenant id is set inside the transaction and gone after it", async () => {
    const pool = makePool(1);
    const before = await readFromPool(pool);
    // The quote breaks an id that is pasted into the SQL.
    const inside = await createWithTenant(pool)("o'brien", readFromTx);
    const after = await readFromPool(pool);

    expect(before.tenant ?? "").toBe("");
    expect(inside.tenant).toBe("o'brien");
    expect(after.tenant ?? "").toBe("");
    expect([inside.pid, after.pid]).toEqual([before.pid, before.pid]);
  });

  it("4: rejects with fn's error and leaves no tenant id behind", async () => {
    const pool = makePool(1);
    const failure = new Error("fn failed");
    let inside: Session | undefined;

    await expect(
      createWithTenant(pool)("tenant-a", async (tx) => {
        inside = await readFromTx(tx);
        throw failure;
      }),
    ).rejects.toBe(failure);

    const after = await readFromPool(pool);
    expect(inside?.tenant).toBe("tenant-a");
    expect(after.tenant ?? "").toBe("");
    expect(after.pid).toBe(inside?.pid);
  });

  it("5: control, a session-level setting is still there on the next query", async () => {
    const pool = makePool(1);
    await pool.query("select set_config('app.tenant_id', 'tenant-a', false)");

    expect((await readFromPool(pool)).tenant).toBe("tenant-a");
  });

  it("6: 50 parallel tenants on a pool of 5 each see only their own id", async () => {
    const withTenant = createWithTenant(makePool(5));
    const ids = Array.from({ length: 50 }, (_, i) => `tenant-${i}`);

    const seen = await Promise.all(
      ids.map((id) =>
        withTenant(id, async (tx) => {
          const first = await readFromTx(tx);
          await tx.execute("select pg_sleep(0.01)"); // lets the calls overlap
          const second = await readFromTx(tx);
          return [first.tenant, second.tenant];
        }),
      ),
    );

    expect(seen).toEqual(ids.map((id) => [id, id]));
  });

  it("7: rejects an empty tenant id before it takes a connection", async () => {
    const pool = makePool(1);
    const fn = vi.fn(async () => {});

    await expect(createWithTenant(pool)("", fn)).rejects.toThrow("tenant id");

    expect(fn).not.toHaveBeenCalled();
    expect(pool.totalCount).toBe(0);
  });

  it("10: a leftover of an ended call cannot run inside another tenant's", async () => {
    const pool = makePool(1);
    const withTenant = createWithTenant(pool);
    // Drizzle wraps the guard's error as the cause.
    const guard = ["cause.message", "tx used after withTenant ended"] as const;

    // Tenant A commits, leaving its tx and a query that nobody awaited.
    let keptTx!: TenantTransaction;
    let keptQuery!: PromiseLike<unknown>;
    await withTenant("tenant-a", async (tx) => {
      keptTx = tx;
      keptQuery = tx.execute(READ_SESSION);
    });

    // Tenant A rolls back while a branch of its Promise.all still waits for B.
    let startBranch!: () => void;
    const bIsRunning = new Promise<void>((resolve) => {
      startBranch = resolve;
    });
    let lateBranch!: Promise<unknown>;
    await expect(
      withTenant("tenant-a", (tx) => {
        lateBranch = bIsRunning.then(() => tx.execute(READ_SESSION));
        return Promise.all([lateBranch, Promise.reject(new Error("A failed"))]);
      }),
    ).rejects.toThrow("A failed");

    // All three now send their query inside tenant B's transaction.
    const seenByB = await withTenant("tenant-b", async (tx) => {
      startBranch();
      await expect(keptTx.execute(READ_SESSION)).rejects.toHaveProperty(
        ...guard,
      );
      await expect(keptQuery).rejects.toHaveProperty(...guard);
      await expect(lateBranch).rejects.toHaveProperty(...guard);
      return (await readFromTx(tx)).tenant;
    });

    expect(seenByB).toBe("tenant-b");
    expect(pool.idleCount).toBe(1);
  });
});
