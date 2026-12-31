// Can one tenant see or change another's row? Acceptance tests 29 to 32 of
// docs/specs/1.3.md and 62 and 63 of docs/specs/1.4.md, on the database that
// tests/setup/database.ts migrates. The app's queries run as app_runtime.
// app_maintenance, which skips row-level security, only shows what is really in
// the table. Each test makes its own tenants, whose ids are UUIDs, so they are
// safe inside the SQL text.
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";
import { createPool } from "@/server/db/pool";
import { workspaceProfiles } from "@/server/db/schema";
import {
  createWithTenant,
  type TenantTransaction,
} from "@/server/db/with-tenant";
import { databaseLogins } from "../setup/database";

const logins = databaseLogins();

// Each test gets pools of its own, ended when the test finishes.
function makePool(url: string, max: number) {
  const pool = createPool(url, { max });
  onTestFinished(() => pool.end());
  return pool;
}

// A profile's tenant is a workspace, so each tenant needs an organization.
// app_auth makes them: app_runtime has no right on the schema auth.
async function organizations(count: number) {
  const pool = makePool(logins.app_auth, 1);
  const { rows } = await pool.query<{ id: string }>(
    `insert into auth.organization (name, slug)
     select 'Test', gen_random_uuid()::text from generate_series(1, $1)
     returning id`,
    [count],
  );
  return rows.map((row) => row.id);
}

function insertProfile(tx: TenantTransaction, tenantId: string, name: string) {
  return tx.insert(workspaceProfiles).values({ tenantId, name });
}

// No filter: what comes back is up to the database alone.
function readProfiles(tx: TenantTransaction) {
  return tx
    .select({
      tenantId: workspaceProfiles.tenantId,
      name: workspaceProfiles.name,
    })
    .from(workspaceProfiles);
}

// Two tenants with one row each, and the app's way to act as either.
async function twoTenants() {
  const withTenant = createWithTenant(makePool(logins.app_runtime, 1));
  const [a, b] = await organizations(2);
  await withTenant(a, (tx) => insertProfile(tx, a, "A"));
  await withTenant(b, (tx) => insertProfile(tx, b, "B"));
  return { withTenant, a, b };
}

// What is really stored for these tenants.
async function stored(...tenantIds: string[]) {
  const pool = makePool(logins.app_maintenance, 1);
  const { rows } = await pool.query(
    "select * from app.workspace_profiles where tenant_id = any($1) order by name",
    [tenantIds],
  );
  return rows;
}

describe("tenant isolation", () => {
  it("29: a read without a filter returns the own row and only that one", async () => {
    const { withTenant, a, b } = await twoTenants();

    expect(await withTenant(a, readProfiles)).toEqual([
      { tenantId: a, name: "A" },
    ]);
    // Both rows are there, so the second one was hidden.
    expect(await stored(a, b)).toHaveLength(2);
  });

  it("30: cannot update, delete, insert or take over another tenant's row", async () => {
    const { withTenant, a, b } = await twoTenants();
    const [before] = await stored(b);
    const changed = (statement: string) =>
      withTenant(a, async (tx) => (await tx.execute(statement)).rowCount);

    const update = "update app.workspace_profiles set name = 'taken'";
    expect(await changed(`${update} where tenant_id = '${b}'`)).toBe(0);
    expect(
      await changed(
        `delete from app.workspace_profiles where tenant_id = '${b}'`,
      ),
    ).toBe(0);
    // Control: the same statement does change the own row.
    expect(await changed(`${update} where tenant_id = '${a}'`)).toBe(1);

    const insert = (tenantId: string) =>
      `insert into app.workspace_profiles (tenant_id, name) values ('${tenantId}', 'taken')`;
    const noRow = randomUUID();
    for (const statement of [
      insert(b),
      `${insert(b)} on conflict (tenant_id) do update set name = 'taken'`,
      `update app.workspace_profiles set tenant_id = '${b}' where tenant_id = '${a}'`,
      // The same error as for b, so it does not show who has a row.
      insert(noRow),
    ]) {
      // The message too: a missing grant is also 42501.
      await expect(changed(statement), statement).rejects.toMatchObject({
        cause: {
          code: "42501",
          message:
            'new row violates row-level security policy for table "workspace_profiles"',
        },
      });
    }

    expect(await stored(b, noRow)).toEqual([before]);
  });

  it("31: without a tenant, a read returns no rows and no error", async () => {
    const { a } = await twoTenants();
    const pool = makePool(logins.app_runtime, 1);
    const read = `
      select current_setting('app.tenant_id', true) as tenant,
        pg_backend_pid() as pid,
        (select count(*)::int from app.workspace_profiles) as count`;

    const fresh = (await pool.query(read)).rows[0];
    const inside = await createWithTenant(pool)(
      a,
      async (tx) => (await tx.execute(read)).rows[0],
    );
    const after = (await pool.query(read)).rows[0];

    const { pid } = fresh;
    expect(fresh).toEqual({ tenant: null, pid, count: 0 });
    // Control: the same query sees the row once there is a tenant.
    expect(inside).toEqual({ tenant: a, pid, count: 1 });
    expect(after).toEqual({ tenant: "", pid, count: 0 });
  });

  it("32: 50 tenants on a pool of 5 each see only their own row", async () => {
    const pool = makePool(logins.app_runtime, 5);
    const withTenant = createWithTenant(pool);
    const ids = await organizations(50);

    const seen = await Promise.all(
      ids.map(async (id) => {
        await withTenant(id, (tx) => insertProfile(tx, id, id));
        return Promise.all([
          withTenant(id, readProfiles),
          withTenant(id, readProfiles),
        ]);
      }),
    );

    expect(seen).toEqual(
      ids.map((id) => {
        const own = [{ tenantId: id, name: id }];
        return [own, own];
      }),
    );

    const plain = await Promise.all(
      Array.from({ length: 20 }, () =>
        pool.query("select tenant_id from app.workspace_profiles"),
      ),
    );
    expect(plain.flatMap((result) => result.rows)).toEqual([]);
    expect(await stored(...ids)).toHaveLength(50);
  });

  it("62: a profile needs a workspace that exists, which app_runtime cannot see", async () => {
    const pool = makePool(logins.app_runtime, 1);
    const withTenant = createWithTenant(pool);
    const [known] = await organizations(1);
    const unknown = randomUUID();

    await expect(
      pool.query("select from auth.organization"),
    ).rejects.toHaveProperty("code", "42501");
    await withTenant(known, (tx) => insertProfile(tx, known, "known"));
    await expect(
      withTenant(unknown, (tx) => insertProfile(tx, unknown, "unknown")),
    ).rejects.toMatchObject({ cause: { code: "23503" } });

    expect(await stored(known, unknown)).toMatchObject([{ name: "known" }]);
  });
});
