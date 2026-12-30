// Vitest runs this once per run of the integration tests. It makes a fresh
// database (make-database.ts) and hands its logins to the tests
// (docs/specs/1.3.md). On a server that is not local it does nothing, so that
// with-tenant.test.ts still runs on Neon.
import { inject } from "vitest";
import type { TestProject } from "vitest/node";
import { type DatabaseLogins, makeDatabase } from "./make-database";

export { ROLES } from "./make-database";

declare module "vitest" {
  interface ProvidedContext {
    databaseLogins: DatabaseLogins;
  }
}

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
  const logins = await makeDatabase(project.config.env.DATABASE_URL ?? "");
  if (logins) {
    project.provide("databaseLogins", logins);
  }
}
