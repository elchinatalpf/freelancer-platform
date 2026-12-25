import "server-only";

import { Pool, type PoolConfig } from "pg";

export function createPool(
  connectionString: string,
  options?: Omit<PoolConfig, "connectionString">,
): Pool {
  const pool = new Pool({ ...options, connectionString });
  // A dropped connection emits "error", on the pool while it is idle and on the
  // client while it is checked out. Without a listener, that ends the process.
  // Only the message is logged: the pool hangs the whole client, password
  // included, on the error.
  const logError = (error: Error) => {
    console.error(`database connection error: ${error.message}`);
  };
  pool.on("error", logError);
  pool.on("connect", (client) => client.on("error", logError));
  return pool;
}
