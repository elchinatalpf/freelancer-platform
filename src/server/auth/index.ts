import "server-only";

import { headers } from "next/headers";
import { env } from "@/env";
import { createPool } from "@/server/db/pool";
import { createAuth } from "./auth";

const { APP_URL, AUTH_DATABASE_URL, BETTER_AUTH_SECRET, TEST_OAUTH_URL } = env;

// The app's one instance. createPool connects only at the first query.
export const auth = createAuth(
  AUTH_DATABASE_URL && BETTER_AUTH_SECRET
    ? {
        pool: createPool(AUTH_DATABASE_URL),
        appUrl: APP_URL,
        secret: BETTER_AUTH_SECRET,
        testOauthUrl: TEST_OAUTH_URL,
      }
    : null,
);

// The user and workspace of the current request, or null without a valid session.
export async function getSession() {
  return auth.readSession(await headers());
}
