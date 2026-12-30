// The tables of Better Auth 1.7.32 with the organization plugin
// (docs/specs/1.4.md). They are outside RLS, because sign-in has to find a user
// before there is a tenant (ADR 6), and only app_auth has rights on them. The
// property names are Better Auth's field names. No server-only: drizzle-kit loads
// this file in plain Node, and it holds no connection.
import {
  boolean,
  index,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

// Not exported: exported, it adds CREATE SCHEMA to the migration, which fails
// because roles.sql already made the schema.
const auth = pgSchema("auth");

// Better Auth leaves the id to the database (advanced.database.generateId).
const id = () => uuid("id").primaryKey().defaultRandom();
const time = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => time("created_at").notNull().defaultNow();
const updatedAt = () => time("updated_at").notNull().defaultNow();

export const user = auth.table("user", {
  id: id(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });

export const session = auth.table(
  "session",
  {
    id: id(),
    expiresAt: time("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: userId(),
    // NOT NULL, although Better Auth would allow null: should the hook that
    // fills it ever be lost, sign-in fails instead of making a session without
    // a workspace.
    activeOrganizationId: uuid("active_organization_id").notNull(),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = auth.table(
  "account",
  {
    id: id(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: userId(),
    // Better Auth asks for the token columns. They stay null (ADR 6).
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("account_user_id_idx").on(table.userId),
    // Not declared by Better Auth. Every sign-in searches by these two and
    // throws on a second match, so a double row would lock a person out.
    unique("account_provider_id_account_id_unique").on(
      table.providerId,
      table.accountId,
    ),
  ],
);

export const verification = auth.table(
  "verification",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

// The workspace: its id is the tenant id of every tenant table.
export const organization = auth.table("organization", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: createdAt(),
  metadata: text("metadata"),
});

const organizationId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });

export const member = auth.table(
  "member",
  {
    id: id(),
    organizationId: organizationId(),
    // Unique: one workspace per user in release 1 (ADR 6).
    userId: userId().unique(),
    role: text("role").notNull().default("member"),
    createdAt: createdAt(),
  },
  (table) => [index("member_organization_id_idx").on(table.organizationId)],
);

// Nothing uses it, but the organization plugin lists it as required.
export const invitation = auth.table(
  "invitation",
  {
    id: id(),
    organizationId: organizationId(),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").notNull().default("pending"),
    expiresAt: time("expires_at").notNull(),
    createdAt: createdAt(),
    inviterId: uuid("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("invitation_organization_id_idx").on(table.organizationId),
    index("invitation_email_idx").on(table.email),
  ],
);
