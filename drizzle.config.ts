import { defineConfig } from "drizzle-kit";

// For `pnpm db:generate` only, which compares the schema with drizzle/meta/ and
// writes the next migration. No connection string: `pnpm db:migrate` runs
// src/server/db/migrate.ts instead of drizzle-kit, which hides why a migration
// failed (docs/specs/1.3.md).
export default defineConfig({
  dialect: "postgresql",
  // Both files: with one of them, the next migration leaves the other's tables
  // out of its picture.
  schema: ["./src/server/db/schema.ts", "./src/server/auth/schema.ts"],
  out: "./drizzle",
});
