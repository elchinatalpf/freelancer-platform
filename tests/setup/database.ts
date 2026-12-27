// Vitest runs this once per run of the integration tests. It makes a fresh
// database with the three roles and the migrations, and hands their logins to the
// tests (docs/specs/1.3.md). It drops roles, so it does that on a local server
// only.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inject } from "vitest";
import type { TestProject } from "vitest/node";
import { createPool } from "@/server/db/pool";

// database-roles.test.ts of step 1.2 left these two names behind. Kept, so that
// this setup drops what that test made.
const DATABASE = "roles_test";
const ADMIN = "roles_test_admin";

export const ROLES = ["app_owner", "app_runtime", "app_maintenance"] as const;

export type DatabaseLogins = Record<"admin" | (typeof ROLES)[number], string>;

declare module "vitest" {
  interface ProvidedContext {
    databaseLogins: DatabaseLogins;
  }
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ROLES_SQL = new URL("../../src/server/db/roles.sql", import.meta.url);

// For the tests: the connection strings of the shared database.
export function databaseLogins(): DatabaseLogins {
  const logins = inject("databaseLogins");
  if (!logins) {
    throw new Error(
      "There is no test database. tests/setup/database.ts makes one only when DATABASE_URL names localhost or 127.0.0.1, without a query string.",
    );
  }
  return logins;
}

export default async function setup(project: TestProject) {
  // Not process.env: the default in vitest.config.ts never reaches it here.
  const databaseUrl: string = project.config.env.DATABASE_URL ?? "";
  // A query string is refused too, because pg takes a ?host= from it and would
  // connect there. URL.parse, because the error of new URL() shows a malformed
  // string whole.
  const server = URL.parse(databaseUrl);
  if (
    !server ||
    !["localhost", "127.0.0.1"].includes(server.hostname) ||
    server.search !== ""
  ) {
    return;
  }

  // The test database on the same server, for one user.
  const urlFor = (user: string, password: string) => {
    const url = new URL(databaseUrl);
    url.username = user;
    url.password = password;
    url.pathname = `/${DATABASE}`;
    return url.href;
  };
  // Hex, so it needs no escaping in SQL.
  const randomPassword = () => randomBytes(16).toString("hex");

  const adminPassword = randomPassword();
  const superuser = createPool(databaseUrl, { max: 1 });
  try {
    await superuser.query(`drop database if exists ${DATABASE} with (force)`);
    // Roles belong to the whole server. roles.sql also leaves grants on the
    // database it ran in, and a role with a grant cannot be dropped.
    const { rows } = await superuser.query<{ rolname: string }>(
      "select rolname from pg_roles where rolname = any($1)",
      [ROLES],
    );
    for (const { rolname } of rows) {
      await superuser.query(`drop owned by ${rolname} cascade`);
    }
    // The test admin goes too: it may alter only the roles that it created.
    await superuser.query(
      `drop role if exists ${[...ROLES, ADMIN].join(", ")}`,
    );
    await superuser.query(
      `create role ${ADMIN} login createrole bypassrls password '${adminPassword}'`,
    );
    await superuser.query(`create database ${DATABASE} owner ${ADMIN}`);
  } finally {
    await superuser.end();
  }

  const logins = { admin: urlFor(ADMIN, adminPassword) } as DatabaseLogins;
  const admin = createPool(logins.admin, { max: 1 });
  try {
    // Several statements in one query, so one transaction.
    await admin.query(await readFile(ROLES_SQL, "utf8"));
    for (const role of ROLES) {
      const password = randomPassword();
      await admin.query(`alter role ${role} password '${password}'`);
      logins[role] = urlFor(role, password);
    }
  } finally {
    await admin.end();
  }

  // The same command as on Neon.
  await promisify(execFile)("pnpm", ["db:migrate"], {
    cwd: ROOT,
    env: { ...process.env, MIGRATION_DATABASE_URL: logins.app_owner },
  });
  project.provide("databaseLogins", logins);
}
