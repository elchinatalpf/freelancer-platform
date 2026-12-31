// Who reaches the tables of sign-in? Only app_auth, and it reaches nothing else:
// acceptance test 61 of docs/specs/1.4.md, on a real Postgres.
import { describe, expect, it, onTestFinished } from "vitest";
import { createPool } from "@/server/db/pool";
import { databaseLogins } from "../setup/database";

const logins = databaseLogins();

function connect(url: string) {
  const pool = createPool(url, { max: 1 });
  onTestFinished(() => pool.end());
  return pool;
}

// Every privilege on a table, or on a column of it, that the role holds by any
// way: its own grants, PUBLIC's and those of a role it is in.
const PRIVILEGES = `
  select c.relname, p as privilege
  from pg_class c,
    unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
      'REFERENCES', 'TRIGGER', 'MAINTAIN']) as p
  where c.relnamespace = 'auth'::regnamespace and c.relkind = 'r'
    and (has_table_privilege($1, c.oid, p)
      or (p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
        and has_any_column_privilege($1, c.oid, p)))`;

describe("the rights on the schema auth", () => {
  it.each(["app_runtime", "app_maintenance"] as const)(
    "61: %s has none",
    async (role) => {
      const admin = connect(logins.admin);

      const usage = await admin.query(
        "select has_schema_privilege($1, 'auth', 'USAGE') as usage",
        [role],
      );
      expect(usage.rows).toEqual([{ usage: false }]);
      expect((await admin.query(PRIVILEGES, [role])).rows).toEqual([]);
      // Control: the same query does find app_auth's rights.
      expect(
        (await admin.query(PRIVILEGES, ["app_auth"])).rows.length,
      ).toBeGreaterThan(0);
    },
  );

  it("61: a select as app_runtime fails with 42501", async () => {
    await expect(
      connect(logins.app_runtime).query("select * from auth.session"),
    ).rejects.toHaveProperty("code", "42501");
  });

  it("61: app_auth reads and writes there", async () => {
    const auth = connect(logins.app_auth);
    const slug = "auth-roles-test";

    const { rows } = await auth.query(
      "insert into auth.organization (name, slug) values ('Test', $1) returning id",
      [slug],
    );
    await auth.query(
      "update auth.organization set name = 'Renamed' where id = $1",
      [rows[0].id],
    );
    const read = await auth.query(
      "select name from auth.organization where id = $1",
      [rows[0].id],
    );
    expect(read.rows).toEqual([{ name: "Renamed" }]);
    const deleted = await auth.query(
      "delete from auth.organization where id = $1",
      [rows[0].id],
    );
    expect(deleted.rowCount).toBe(1);
  });

  it.each([
    "truncate auth.session",
    "create table auth.own (id int)",
    "select * from app.workspace_profiles",
    "set role app_owner",
    "set role app_runtime",
  ])("61: app_auth cannot run %s", async (statement) => {
    await expect(
      connect(logins.app_auth).query(statement),
    ).rejects.toHaveProperty("code", "42501");
  });
});
