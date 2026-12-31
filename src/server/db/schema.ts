// The tables of the app (docs/specs/1.3.md). After a change, `pnpm db:generate`
// writes the next migration. No server-only: drizzle-kit loads this file in plain
// Node, and it holds no connection.
import { sql } from "drizzle-orm";
import { pgPolicy, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";
// Relative: drizzle-kit does not read the @/ alias.
import { organization } from "../auth/schema";

// Not exported: exported, it adds CREATE SCHEMA to the migration, which fails
// because roles.sql already made the schema.
const app = pgSchema("app");

// The row belongs to the tenant of the current transaction (ADR 5). Without one,
// the setting is null or "", and nullif turns both into "no row matches".
const ownTenant = sql`tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid`;

export const workspaceProfiles = app.table(
  "workspace_profiles",
  {
    // A workspace with a profile cannot be deleted: step 6.4 decides how
    // deletion works. app_runtime needs no right on auth for this.
    tenantId: uuid("tenant_id")
      .primaryKey()
      .references(() => organization.id),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  () => [
    pgPolicy("tenant_isolation", {
      as: "permissive",
      for: "all",
      to: "app_runtime",
      using: ownTenant,
      withCheck: ownTenant,
    }),
  ],
);
