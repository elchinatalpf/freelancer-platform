import { defineConfig } from "drizzle-kit";

// For `pnpm db:generate` only, which compares the schema with drizzle/meta/ and
// writes the next migration. No connection string: `pnpm db:migrate` runs
// src/server/db/migrate.ts instead of drizzle-kit, which hides why a migration
// failed (docs/specs/1.3.md).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
});
