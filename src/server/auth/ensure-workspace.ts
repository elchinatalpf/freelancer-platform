import "server-only";

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { member, organization, user } from "./schema";

// The id of the user's workspace, which it makes if there is none (ADR 6). One
// transaction of our own, not the plugin's createOrganization, which is not
// atomic. The pool is app_auth's.
export function ensureWorkspace(pool: Pool, userId: string): Promise<string> {
  return drizzle(pool).transaction(async (tx) => {
    // The lock makes a second call for this user wait until this one has
    // committed, and then it finds the member.
    const [owner] = await tx
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");
    if (!owner) {
      throw new Error("ensureWorkspace: there is no such user");
    }

    const [existing] = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId));
    if (existing) {
      return existing.organizationId;
    }

    // The slug is the id: the public slug belongs to the profile (1.6, 1.7).
    const id = randomUUID();
    await tx.insert(organization).values({ id, name: owner.name, slug: id });
    await tx
      .insert(member)
      .values({ organizationId: id, userId, role: "owner" });
    return id;
  });
}
