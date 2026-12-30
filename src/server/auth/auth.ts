import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth, organization } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { ensureWorkspace } from "./ensure-workspace";
import { logFailure } from "./log";
import * as schema from "./schema";

export type AuthOptions = {
  // Logs in as app_auth.
  pool: Pool;
  appUrl: string;
  secret: string;
  // The fake OAuth server of local runs and CI. src/env.ts allows it on
  // localhost only.
  testOauthUrl?: string;
};

export type Session = {
  user: { id: string; name: string; email: string };
  workspace: { id: string; name: string };
};

const BASE_PATH = "/api/auth";
const SEVEN_DAYS = 60 * 60 * 24 * 7;

const providersOf = ({ testOauthUrl }: AuthOptions) =>
  testOauthUrl ? ["test"] : [];

// The Drizzle adapter. With its transaction, a new user and their account are
// saved together or not at all. Only a test's control turns it off.
export function authDatabase(pool: Pool, transaction = true) {
  return drizzleAdapter(drizzle(pool), {
    provider: "pg",
    schema,
    transaction,
  });
}

// What betterAuth() gets. A function of its own, so that a test can change one
// setting for a control. docs/specs/1.4.md gives the reason for each.
export function authOptions(options: AuthOptions) {
  const { pool, appUrl, secret, testOauthUrl } = options;
  return {
    baseURL: appUrl,
    basePath: BASE_PATH,
    secret,
    database: authDatabase(pool),
    advanced: {
      // False looks wrong and is right: true would put __Secure- in front of
      // the name, and the __Host- prefix must come first.
      useSecureCookies: false,
      cookiePrefix: "__Host-app",
      defaultCookieAttributes: { secure: true, path: "/" },
      database: { generateId: "uuid" as const },
    },
    account: {
      accountLinking: { disableImplicitLinking: true },
      updateAccountOnSignIn: false,
    },
    // No copy of the session in a cookie, so a deleted session is gone at once.
    session: { expiresIn: SEVEN_DAYS, disableSessionRefresh: true },
    databaseHooks: {
      // The app calls no provider after the sign-in, so it keeps no token.
      account: {
        create: {
          before: async <T extends object>(account: T) => ({
            data: {
              ...account,
              accessToken: null,
              refreshToken: null,
              idToken: null,
            },
          }),
        },
      },
      session: {
        create: {
          before: async <T extends { userId: string }>(session: T) => ({
            data: {
              ...session,
              activeOrganizationId: await ensureWorkspace(pool, session.userId),
            },
          }),
        },
      },
    },
    onAPIError: {
      // Nobody sees Better Auth's own error page.
      errorURL: new URL("/sign-in", appUrl).href,
      // Without this, an error that is not an APIError ends in a console.error
      // of Better Auth's router, which prints a failed query with its values.
      // Thrown, it reaches handle() below.
      throw: true,
    },
    logger: {
      log: (level: string, _message: string, ...args: unknown[]) =>
        logFailure(level, args),
    },
    plugins: [
      organization(),
      ...(testOauthUrl
        ? [
            genericOAuth({
              config: [
                {
                  providerId: "test",
                  clientId: "test",
                  clientSecret: "test",
                  authorizationUrl: `${testOauthUrl}/authorize`,
                  tokenUrl: `${testOauthUrl}/token`,
                  userInfoUrl: `${testOauthUrl}/userinfo`,
                },
              ],
            }),
          ]
        : []),
      // Last: it copies the cookies of every call into Next.js.
      nextCookies(),
    ],
  };
}

// RFC 9457 (ADR 7).
function problem(status: 404 | 405, pathname: string) {
  const [title, detail] =
    status === 404
      ? ["Not Found", "There is nothing at this address."]
      : ["Method Not Allowed", "This address answers GET only."];
  return Response.json(
    { type: "about:blank", title, status, detail, instance: pathname },
    {
      status,
      headers: {
        "Content-Type": "application/problem+json",
        ...(status === 405 && { Allow: "GET" }),
      },
    },
  );
}

function signInOn(options: AuthOptions) {
  const auth = betterAuth(authOptions(options));
  const db = drizzle(options.pool);
  const providers = providersOf(options);
  const callbacks = providers.map((id) => `${BASE_PATH}/callback/${id}`);

  const toSignIn = (code?: string) => {
    const url = new URL("/sign-in", options.appUrl);
    if (code) {
      url.searchParams.set("error", code);
    }
    return Response.redirect(url, 302);
  };

  // Runs a call into Better Auth. Its errors can hold a query's values, so the
  // one thrown from here is new, without a cause.
  async function guarded<T>(failed: string, call: () => Promise<T>) {
    try {
      return await call();
    } catch (error) {
      logFailure("error", [error]);
      throw new Error(failed);
    }
  }

  return {
    providers,
    api: auth.api,

    // The Route Handler. It lists what is open: a GET to a callback of a
    // configured provider, and to the error path. Method and path are compared
    // exactly, and nothing else reaches Better Auth.
    async handle(request: Request): Promise<Response> {
      const { pathname, searchParams } = new URL(request.url);
      const isCallback = callbacks.includes(pathname);
      if (!isCallback && pathname !== `${BASE_PATH}/error`) {
        return problem(404, pathname);
      }
      if (request.method !== "GET") {
        return problem(405, pathname);
      }
      if (!isCallback) {
        const code = searchParams.get("error") ?? "";
        return toSignIn(/^[a-z0-9_]+$/.test(code) ? code : undefined);
      }
      try {
        const response = await auth.handler(request);
        if (response.status < 500) {
          return response;
        }
        logFailure("error", []);
      } catch (error) {
        logFailure("error", [error]);
      }
      return toSignIn("unexpected");
    },

    // What getSession() returns: never the session token.
    readSession(headers: Headers): Promise<Session | null> {
      return guarded("The session could not be read.", async () => {
        const found = await auth.api.getSession({ headers });
        if (!found) {
          return null;
        }
        const { id, name, email } = found.user;
        // The organization plugin's field. The plugin list above is too loose
        // for TypeScript to see it, and the column is NOT NULL.
        const { activeOrganizationId } =
          found.session as typeof found.session & {
            activeOrganizationId: string;
          };
        // Joined to the member, so only a workspace that is the user's own.
        const [workspace] = await db
          .select({
            id: schema.organization.id,
            name: schema.organization.name,
          })
          .from(schema.organization)
          .innerJoin(
            schema.member,
            eq(schema.member.organizationId, schema.organization.id),
          )
          .where(
            and(
              eq(schema.organization.id, activeOrganizationId),
              eq(schema.member.userId, id),
            ),
          );
        return workspace ? { user: { id, name, email }, workspace } : null;
      });
    },

    // The provider's address, where the visitor goes to sign in.
    startSignIn(provider: string): Promise<string> {
      return guarded("Sign-in could not be started.", async () => {
        const { url } = await auth.api.signInSocial({
          body: {
            provider,
            callbackURL: "/dashboard",
            errorCallbackURL: "/sign-in",
          },
        });
        if (!url) {
          throw new Error("Better Auth gave no address");
        }
        return url;
      });
    },

    endSession(headers: Headers): Promise<void> {
      return guarded("Sign-out failed.", async () => {
        await auth.api.signOut({ headers });
        // signOut only logs a delete that failed, so look again.
        if (await auth.api.getSession({ headers })) {
          throw new Error("the session is still there");
        }
      });
    },
  };
}

function signInOff() {
  return {
    providers: [] as string[],
    api: null,
    handle: async (request: Request) =>
      problem(404, new URL(request.url).pathname),
    readSession: async (): Promise<Session | null> => null,
    startSignIn: async (): Promise<string> => {
      throw new Error("Sign-in is off.");
    },
    endSession: async (): Promise<void> => {},
  };
}

// Sign-in that is on.
export type Auth = ReturnType<typeof signInOn>;

// Everything a test must run against its own database. null: sign-in is off.
export function createAuth(options: AuthOptions): Auth;
export function createAuth(
  options: AuthOptions | null,
): Auth | ReturnType<typeof signInOff>;
export function createAuth(options: AuthOptions | null) {
  return options ? signInOn(options) : signInOff();
}
