import "server-only";

import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";

export type TenantTransaction = Parameters<
  Parameters<NodePgDatabase["transaction"]>[0]
>[0];

// Runs fn in one transaction that knows its tenant (ADR 5). The setting is local
// to that transaction, so the next user of the pooled connection does not see it.
export function createWithTenant(pool: Pool) {
  return async function withTenant<T>(
    tenantId: string,
    fn: (tx: TenantTransaction) => Promise<T>,
  ): Promise<T> {
    if (!tenantId) {
      throw new Error("withTenant needs a tenant id");
    }
    const client = await pool.connect();
    let ended = false;
    try {
      const db = drizzle(refuseQueriesOnce(client, () => ended));
      return await db.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('app.tenant_id', ${tenantId}, false)`,
        );
        return fn(tx);
      });
    } finally {
      ended = true;
      client.release();
    }
  };
}

// The client goes back to the pool, but a tx kept from this call still points at
// it and would run inside another tenant's transaction. So Drizzle gets this
// Proxy, whose query rejects once the transaction has settled. Known limit: a
// query sent while COMMIT or ROLLBACK is still running gets through.
function refuseQueriesOnce(
  client: PoolClient,
  hasEnded: () => boolean,
): PoolClient {
  return new Proxy(client, {
    get(target, property) {
      if (property === "query") {
        // The flag is read when the query is sent, not when query is looked up.
        return (...args: unknown[]) =>
          hasEnded()
            ? Promise.reject(new Error("tx used after withTenant ended"))
            : Reflect.apply(target.query, target, args);
      }
      const value: unknown = Reflect.get(target, property);
      // Bound, or the method loses `this`.
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
