CREATE TABLE "app"."workspace_profiles" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."workspace_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "app"."workspace_profiles" AS PERMISSIVE FOR ALL TO "app_runtime" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Added by hand, because drizzle-kit writes neither (docs/specs/1.3.md). Without
-- FORCE, the table's owner would skip the policy.
ALTER TABLE "app"."workspace_profiles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Never TRUNCATE, which row-level security does not cover.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "app"."workspace_profiles" TO "app_runtime", "app_maintenance";