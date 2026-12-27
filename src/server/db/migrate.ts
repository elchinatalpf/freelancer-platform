// `pnpm db:migrate`: applies drizzle/ to the database that MIGRATION_DATABASE_URL
// names, as app_owner (docs/specs/1.3.md). Plain Node runs this file, so it has
// no @/ alias, no server-only and no TypeScript that needs compiling.
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

// pg would fill an empty string with its own defaults and connect somewhere else.
const connectionString = process.env.MIGRATION_DATABASE_URL;
if (!connectionString) {
  console.error(
    "Migration not started: set MIGRATION_DATABASE_URL to the direct connection string of app_owner.",
  );
  process.exit(1);
}

let client: Client | undefined;
try {
  // Inside the try: the constructor throws on a malformed string.
  client = new Client({ connectionString });
  // A connection that drops between two queries emits "error". Without a
  // listener, Node would print the whole error object. The next query fails and
  // reports it below.
  client.on("error", () => {});
  await client.connect();
  await migrate(drizzle(client), {
    migrationsFolder: MIGRATIONS,
    migrationsSchema: "app",
  });
  console.log("Migrations applied: the database is up to date.");
} catch (error) {
  // Drizzle's message holds the whole query; the cause says why it failed. Never
  // the error object or the connection string: they can hold the password.
  const reason = (error as Error).cause ?? error;
  const { code, message } = reason as { code?: string; message?: string };
  console.error(`Migration failed: ${code ?? "no code"} ${message}`);
  process.exitCode = 1;
} finally {
  await client?.end();
}
