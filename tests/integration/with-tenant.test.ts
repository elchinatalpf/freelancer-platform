// withTenant on a real Postgres: acceptance tests 3 to 7 and 10 of
// docs/specs/1.1.md and 14 to 17 of docs/specs/1.2.md. None needs a table, so
// app_runtime can run the file on Neon (docs/runbooks/database-roles.md).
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
function makePool(max: number, options?: { query_timeout: number }) {
  const pool = createPool(databaseUrl!, { ...options, max });
  onTestFinished(() => pool.end());
  return pool;
}

async function readFromPool(pool: ReturnType<typeof createPool>) {
  return (await pool.query<Session>(READ_SESSION)).rows[0];
}

async function readFromTx(tx: TenantTransaction) {
  return (await tx.execute<Session>(READ_SESSION)).rows[0];
}

// Ends a connection from the server's side, as a restart or a network drop would.
async function terminate(pid: number) {
  await makePool(1).query("select pg_terminate_backend($1)", [pid]);
}

// The listeners of createPool write to the log. This keeps the log out of the
// test output, and lets a test read it.
function spyOnLog() {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  return log;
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
    const pool = makePool(5);
    const withTenant = createWithTenant(pool);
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

    const after = await Promise.all(
      Array.from({ length: 20 }, () => readFromPool(pool)),
    );
    expect(after.filter((session) => session.tenant)).toEqual([]);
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

  it("14: a rollback that times out cannot be committed by the next tenant", async () => {
    const pool = makePool(1, { query_timeout: 1000 });
    const withTenant = createWithTenant(pool);
    let xid!: string;

    await expect(
      withTenant("tenant-a", async (tx) => {
        // Read before the nested transaction, so that its ROLLBACK TO SAVEPOINT
        // stays the last command and only the status shows the open transaction.
        const read = await tx.execute<{ xid: string }>(
          "select pg_current_xact_id() as xid",
        );
        xid = read.rows[0].xid;
        await expect(
          tx.transaction((inner) => inner.execute("select 1 / 0")),
        ).rejects.toThrow();
        // Longer than two timeouts: this query gives up, and then ROLLBACK
        // does, still waiting behind it and so never sent.
        await tx.execute("select pg_sleep(2.5)");
      }),
    ).rejects.toMatchObject({
      query: "rollback",
      cause: { message: "Query read timeout" },
    });

    await withTenant("tenant-b", readFromTx); // commits

    const { rows } = await makePool(1).query<{ status: string | null }>(
      "select pg_xact_status($1::xid8) as status",
      [xid],
    );
    expect(["in progress", "aborted"]).toContain(rows[0].status);
  }, 15_000);

  it("14: closes a connection whose BEGIN failed while its status says idle", async () => {
    // A stand-in, because a real BEGIN cannot be made to time out on demand.
    const release = vi.fn();
    const client = {
      query: () => Promise.reject(new Error("Query read timeout")),
      getTransactionStatus: () => "I",
      release,
    };
    const pool = { connect: async () => client };
    const withTenant = createWithTenant(
      pool as unknown as ReturnType<typeof createPool>,
    );

    await expect(withTenant("tenant-a", async () => {})).rejects.toHaveProperty(
      "cause.message",
      "Query read timeout",
    );

    expect(release).toHaveBeenCalledWith(true);
  });

  it("15: rejects when fn catches a failed query, because nothing was saved", async () => {
    const withTenant = createWithTenant(makePool(1));

    await expect(
      withTenant("tenant-a", async (tx) => {
        await tx.execute("select 1 / 0").catch(() => {});
      }),
    ).rejects.toThrow("nothing was saved");
  });

  it("16: commits when fn catches a failed nested transaction", async () => {
    const withTenant = createWithTenant(makePool(1));

    await expect(
      withTenant("tenant-a", async (tx) => {
        await tx
          .transaction((inner) => inner.execute("select 1 / 0"))
          .catch(() => {});
        return "saved";
      }),
    ).resolves.toBe("saved");
  });

  it("17: replaces a connection that drops while it is idle", async () => {
    const log = spyOnLog();
    const pool = makePool(1);
    const { pid } = await readFromPool(pool);

    await terminate(pid);
    // Until the pool has noticed, it can hand out the dead connection.
    await vi.waitFor(() => expect(pool.totalCount).toBe(0));

    const next = await createWithTenant(pool)("tenant-a", readFromTx);
    expect(next.tenant).toBe("tenant-a");
    expect(next.pid).not.toBe(pid);
    // Messages only: the pool hangs the whole client, password included, on
    // the error.
    expect(log).toHaveBeenCalled();
    for (const args of log.mock.calls) {
      expect(args).toEqual([expect.any(String)]);
    }
  });

  it("17: fails only the call whose connection drops inside withTenant", async () => {
    spyOnLog();
    const pool = makePool(1);
    const withTenant = createWithTenant(pool);
    let dropped!: Promise<void>;
    pool.once("acquire", (client) => {
      dropped = new Promise((resolve) => client.once("end", () => resolve()));
    });
    let pid!: number;

    await expect(
      withTenant("tenant-a", async (tx) => {
        pid = (await readFromTx(tx)).pid;
        await terminate(pid);
        await dropped; // so no query is running when the error arrives
        await readFromTx(tx);
      }),
    ).rejects.toThrow();

    const next = await withTenant("tenant-b", readFromTx);
    expect(next.tenant).toBe("tenant-b");
    expect(next.pid).not.toBe(pid);
  });
});
