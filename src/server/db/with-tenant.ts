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
    let lastCommand: string | undefined;
    try {
      const db = drizzle(
        guardClient(
          client,
          () => ended,
          (command) => {
            lastCommand = command;
          },
        ),
      );
      const value = await db.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('app.tenant_id', ${tenantId}, true)`,
        );
        return fn(tx);
      });
      // After a failed query, Postgres answers COMMIT with ROLLBACK and no
      // error. An fn that caught that query's error would otherwise seem to
      // have saved its work.
      if (lastCommand !== "COMMIT") {
        throw new Error(
          "withTenant: the transaction was rolled back, so nothing was saved",
        );
      }
      return value;
    } finally {
      ended = true;
      // The client is kept only if its transaction is surely over. A query that
      // timed out can leave one open, and the next tenant's COMMIT would save
      // it. Neither check is enough alone: after ROLLBACK TO SAVEPOINT the last
      // command is ROLLBACK with the transaction still open, and after a BEGIN
      // that timed out the status is still "I" from the answer before.
      const over =
        client.getTransactionStatus() === "I" &&
        (lastCommand === "COMMIT" || lastCommand === "ROLLBACK");
      client.release(!over); // true closes the connection
    }
  };
}

// The client goes back to the pool, but a tx kept from this call still points at
// it and would run inside another tenant's transaction. So Drizzle gets this
// Proxy, whose query rejects once the transaction has settled. Known limit: a
// query sent while COMMIT or ROLLBACK is still running gets through. The Proxy
// also reports the command of each result, such as COMMIT.
function guardClient(
  client: PoolClient,
  hasEnded: () => boolean,
  onResult: (command: string) => void,
): PoolClient {
  return new Proxy(client, {
    get(target, property) {
      if (property === "query") {
        // An async function runs to its first await at once, so the flag is
        // read when the query is sent, not when query is looked up.
        return async (...args: unknown[]) => {
          if (hasEnded()) {
            throw new Error("tx used after withTenant ended");
          }
          const result = await Reflect.apply(target.query, target, args);
          onResult(result.command);
          return result;
        };
      }
      const value: unknown = Reflect.get(target, property);
      // Bound, or the method loses `this`.
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
