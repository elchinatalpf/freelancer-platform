// Makes a fresh database with the four roles and the migrations, for the
// integration tests (database.ts) and for e2e (e2e.ts). It drops roles, so it
// does that on a local server only.
//
// It uses pg directly, because Playwright cannot load src/server/db/pool.ts.
// Playwright also loads this file as CommonJS, so no import.meta: files are found
// from the working directory, which is the root for both commands.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";

// database-roles.test.ts of step 1.2 left these two names behind. Kept, so that
// this setup drops what that test made.
const DATABASE = "roles_test";
const ADMIN = "roles_test_admin";

export const ROLES = [
  "app_owner",
  "app_runtime",
  "app_maintenance",
  "app_auth",
] as const;

export type DatabaseLogins = Record<"admin" | (typeof ROLES)[number], string>;

// One connection for what fn does.
async function connected(url: string, fn: (client: Client) => Promise<void>) {
  const client = new Client({ connectionString: url });
  // A dropped connection emits "error", which would end the process without a
  // listener. The next query reports it.
  client.on("error", () => {});
  await client.connect();
  try {
    await fn(client);
  } finally {
    await client.end();
  }
}

// Returns the connection strings of the new database, or null, without a
// connection, when databaseUrl does not name a local server. databaseUrl is the
// superuser's. A role gets the given password, or a random one.
export async function makeDatabase(
  databaseUrl: string,
  passwords: Partial<Record<(typeof ROLES)[number], string>> = {},
): Promise<DatabaseLogins | null> {
  // A query string is refused too, because pg takes a ?host= from it and would
  // connect there. URL.parse, because the error of new URL() shows a malformed
  // string whole.
  const server = URL.parse(databaseUrl);
  if (
    !server ||
    !["localhost", "127.0.0.1"].includes(server.hostname) ||
    server.search !== ""
  ) {
    return null;
  }

  // The test database on the same server, for one user.
  const urlFor = (user: string, password: string) => {
    const url = new URL(databaseUrl);
    url.username = user;
    url.password = password;
    url.pathname = `/${DATABASE}`;
    return url.href;
  };
  // Hex, so it needs no escaping in a URL.
  const randomPassword = () => randomBytes(16).toString("hex");

  const adminPassword = randomPassword();
  await connected(databaseUrl, async (superuser) => {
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
  });

  const logins = { admin: urlFor(ADMIN, adminPassword) } as DatabaseLogins;
  await connected(logins.admin, async (admin) => {
    // Several statements in one query, so one transaction.
    await admin.query(
      await readFile(
        path.join(process.cwd(), "src/server/db/roles.sql"),
        "utf8",
      ),
    );
    for (const role of ROLES) {
      const password = passwords[role] ?? randomPassword();
      await admin.query(
        `alter role ${role} password ${admin.escapeLiteral(password)}`,
      );
      logins[role] = urlFor(role, password);
    }
  });

  // The same command as on Neon.
  await promisify(execFile)("pnpm", ["db:migrate"], {
    cwd: process.cwd(),
    env: { ...process.env, MIGRATION_DATABASE_URL: logins.app_owner },
  });
  return logins;
}
