// roles.sql on a real Postgres: acceptance tests 18 to 22 of docs/specs/1.2.md.
// It drops and creates roles, a database and the schema app, and it sets
// passwords, so it runs only on a local server.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "@/server/db/pool";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    "DATABASE_URL must name a Postgres database for these tests.",
  );
}

// Test 22: thrown before anything connects. A query string is refused too,
// because pg takes a ?host= from it and would connect there instead. URL.parse,
// because the error of new URL() shows a malformed string whole.
const server = URL.parse(databaseUrl);
if (
  !server ||
  !["localhost", "127.0.0.1"].includes(server.hostname) ||
  server.search !== ""
) {
  throw new Error(
    "database-roles.test.ts replaces roles and passwords, so DATABASE_URL must name localhost or 127.0.0.1, without a query string.",
  );
}

const DATABASE = "roles_test";
const ADMIN = "roles_test_admin";
const ROLES = ["app_owner", "app_runtime", "app_maintenance"] as const;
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

// The test database on the same server, for one user.
function urlFor(user: string, password: string) {
  const url = new URL(databaseUrl!);
  url.username = user;
  url.password = password;
  url.pathname = `/${DATABASE}`;
  return url.href;
}

// Hex, so it needs no escaping in SQL.
const randomPassword = () => randomBytes(16).toString("hex");

beforeAll(async () => {
  const superuser = connect(databaseUrl);
  // What an earlier run left. Roles belong to the whole server, and the test
  // admin may alter only the roles that it created.
  await superuser.query(`drop database if exists ${DATABASE} with (force)`);
  await superuser.query("drop schema if exists app cascade");
  await superuser.query(`drop role if exists ${ROLES.join(", ")}`);
  await superuser.query(`drop role if exists ${ADMIN}`);

  const adminPassword = randomPassword();
  await superuser.query(
    `create role ${ADMIN} login createrole bypassrls password '${adminPassword}'`,
  );
  await superuser.query(`create database ${DATABASE} owner ${ADMIN}`);

  admin = connect(urlFor(ADMIN, adminPassword));
  await admin.query(rolesSql); // several statements, so one transaction
  for (const role of ROLES) {
    const password = randomPassword();
    await admin.query(`alter role ${role} password '${password}'`);
    as[role] = connect(urlFor(role, password));
  }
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

    // beforeAll ran it once, so this is the second run.
    await admin.query(rolesSql);
  });

  it("19: app_runtime is no superuser, skips no policy, is in no role and owns nothing", async () => {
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
      { ...plain, rolname: "app_maintenance", rolbypassrls: true, owns: false },
      // It owns the schema app, so the query does see what a role owns.
      { ...plain, rolname: "app_owner", rolbypassrls: false, owns: true },
      { ...plain, rolname: "app_runtime", rolbypassrls: false, owns: false },
    ]);
  });

  it("20: app_runtime reads a table only after a grant, and can do nothing past it", async () => {
    const runtime = as.app_runtime;
    await as.app_owner.query("create table app.granted (id int)");

    // The error names the table: the schema was reached, the grant is missing.
    await expect(
      runtime.query("select * from app.granted"),
    ).rejects.toMatchObject({
      code: "42501",
      message: "permission denied for table granted",
    });

    await as.app_owner.query(
      "grant select, insert, update, delete on app.granted to app_runtime",
    );
    await runtime.query("insert into app.granted values (1)");
    expect((await runtime.query("select id from app.granted")).rows).toEqual([
      { id: 1 },
    ]);

    for (const statement of [
      "truncate app.granted",
      "alter table app.granted disable row level security",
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

  it("21: control, forced row-level security without a policy hides rows from all but app_maintenance", async () => {
    await as.app_owner.query(`
      create table app.forced (id int);
      insert into app.forced values (1);
      alter table app.forced enable row level security;
      alter table app.forced force row level security;
      grant select on app.forced to app_runtime, app_maintenance`);

    const seen: Record<string, number> = {};
    for (const role of ROLES) {
      const { rows } = await as[role].query(
        "select count(*)::int as count from app.forced",
      );
      seen[role] = rows[0].count;
    }

    expect(seen).toEqual({ app_owner: 0, app_runtime: 0, app_maintenance: 1 });
  });
});
