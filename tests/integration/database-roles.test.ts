// roles.sql on a real Postgres: acceptance tests 18 to 21 of docs/specs/1.2.md,
// 36 of docs/specs/1.3.md and 65 of docs/specs/1.4.md. tests/setup/database.ts
// ran roles.sql and the migrations; this file's own tables go into the schema
// role_test, which schema.test.ts does not check.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "@/server/db/pool";
import { databaseLogins, ROLES } from "../setup/database";

const logins = databaseLogins();
const rolesSql = readFileSync(
  new URL("../../src/server/db/roles.sql", import.meta.url),
  "utf8",
);

type Pool = ReturnType<typeof createPool>;
const pools: Pool[] = [];
let admin: Pool;
// Logged in as each role: after a superuser's SET ROLE, app_runtime could still
// switch to app_owner.
const as = {} as Record<(typeof ROLES)[number], Pool>;

function connect(url: string) {
  const pool = createPool(url, { max: 1 });
  pools.push(pool);
  return pool;
}

beforeAll(async () => {
  admin = connect(logins.admin);
  for (const role of ROLES) {
    as[role] = connect(logins[role]);
  }
  await as.app_owner.query(`
    create schema role_test;
    grant usage on schema role_test to app_runtime, app_maintenance, app_auth`);
});

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
});

describe("roles.sql", () => {
  it("18: runs twice for an admin that is not a superuser", async () => {
    const { rows } = await admin.query(`
      select rolsuper, datdba = pg_roles.oid as owns_database
      from pg_roles, pg_database
      where rolname = current_user and datname = current_database()`);
    expect(rows).toEqual([{ rolsuper: false, owns_database: true }]);

    // The setup ran it once, so this is the second run.
    await admin.query(rolesSql);
  });

  it("19, 65: no login is a superuser or in a role, and only app_owner owns something", async () => {
    const { rows } = await admin.query(
      `select rolname, rolsuper, rolbypassrls,
         exists (select from pg_auth_members where member = r.oid) as is_member,
         exists (
           select from pg_shdepend
           where refclassid = 'pg_authid'::regclass and refobjid = r.oid
             and deptype = 'o'
         ) as owns
       from pg_roles r where rolname = any($1) order by rolname`,
      [ROLES],
    );

    const plain = { rolsuper: false, is_member: false };
    expect(rows).toEqual([
      { ...plain, rolname: "app_auth", rolbypassrls: false, owns: false },
      { ...plain, rolname: "app_maintenance", rolbypassrls: true, owns: false },
      // It owns the schemas app and auth, so the query does see what a role owns.
      { ...plain, rolname: "app_owner", rolbypassrls: false, owns: true },
      { ...plain, rolname: "app_runtime", rolbypassrls: false, owns: false },
    ]);
  });

  it("20: app_runtime reads a table only after a grant, and can do nothing past it", async () => {
    const runtime = as.app_runtime;
    await as.app_owner.query("create table role_test.granted (id int)");

    // The error names the table: the schema was reached, the grant is missing.
    await expect(
      runtime.query("select * from role_test.granted"),
    ).rejects.toMatchObject({
      code: "42501",
      message: "permission denied for table granted",
    });

    await as.app_owner.query(
      "grant select, insert, update, delete on role_test.granted to app_runtime",
    );
    await runtime.query("insert into role_test.granted values (1)");
    expect(
      (await runtime.query("select id from role_test.granted")).rows,
    ).toEqual([{ id: 1 }]);

    for (const statement of [
      "truncate role_test.granted",
      "alter table role_test.granted disable row level security",
      "create table app.own (id int)",
      "create table public.own (id int)",
      "create temporary table own (id int)",
      "set role app_owner",
    ]) {
      await expect(runtime.query(statement), statement).rejects.toHaveProperty(
        "code",
        "42501",
      );
    }
  });

  it("65: app_auth reads a table only after a grant, and can do nothing past it", async () => {
    await as.app_owner.query("create table role_test.sign_in (id int)");
    await expect(
      as.app_auth.query("select * from role_test.sign_in"),
    ).rejects.toMatchObject({
      code: "42501",
      message: "permission denied for table sign_in",
    });

    for (const statement of [
      "create table public.own (id int)",
      "create temporary table own (id int)",
      "create schema own",
      "set role app_owner",
    ]) {
      await expect(
        as.app_auth.query(statement),
        statement,
      ).rejects.toHaveProperty("code", "42501");
    }
  });

  it("21: control, forced row-level security without a policy hides rows from all but app_maintenance", async () => {
    await as.app_owner.query(`
      create table role_test.forced (id int);
      insert into role_test.forced values (1);
      alter table role_test.forced enable row level security;
      alter table role_test.forced force row level security;
      grant select on role_test.forced to app_runtime, app_maintenance, app_auth`);

    const seen: Record<string, number> = {};
    for (const role of ROLES) {
      const { rows } = await as[role].query(
        "select count(*)::int as count from role_test.forced",
      );
      seen[role] = rows[0].count;
    }

    expect(seen).toEqual({
      app_owner: 0,
      app_runtime: 0,
      app_maintenance: 1,
      app_auth: 0,
    });
  });

  it("36, 65: of the four roles, only app_owner can create a schema", async () => {
    const { rows } = await admin.query(
      `select rolname,
         has_database_privilege(rolname, current_database(), 'CREATE') as creates
       from pg_roles where rolname = any($1) order by rolname`,
      [ROLES],
    );

    expect(rows).toEqual([
      { rolname: "app_auth", creates: false },
      { rolname: "app_maintenance", creates: false },
      { rolname: "app_owner", creates: true },
      { rolname: "app_runtime", creates: false },
    ]);
    await expect(
      as.app_runtime.query("create schema own"),
    ).rejects.toHaveProperty("code", "42501");
  });
});
