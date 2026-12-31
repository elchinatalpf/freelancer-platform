// Sign-in on a real Postgres, through the fake OAuth server: acceptance tests 51
// to 60 and 78 of docs/specs/1.4.md. "The handler" is createAuth's handle: the
// app's own route cannot stand in for it, because sign-in is off in Vitest.
import { randomBytes, randomUUID } from "node:crypto";
import { format } from "node:util";
import { betterAuth } from "better-auth";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  type Auth,
  authDatabase,
  type AuthOptions,
  authOptions,
  createAuth,
} from "@/server/auth/auth";
import { ensureWorkspace } from "@/server/auth/ensure-workspace";
import { createPool } from "@/server/db/pool";
import { databaseLogins } from "../setup/database";
import { startOAuthServer } from "../setup/oauth-server";

const logins = databaseLogins();
// Nothing listens here: the tests hand each Request to the handler themselves.
const APP_URL = "http://localhost:3000";
const SESSION_COOKIE = "__Host-app.session_token";

// app_auth is the app's login for sign-in. app_owner only adds and removes
// triggers that make a statement fail.
const pool = createPool(logins.app_auth, { max: 10 });
const owner = createPool(logins.app_owner, { max: 1 });
const runtime = createPool(logins.app_runtime, { max: 2 });

let oauth: Awaited<ReturnType<typeof startOAuthServer>>;
let options: AuthOptions;
let auth: Auth;

beforeAll(async () => {
  oauth = await startOAuthServer();
  options = {
    pool,
    appUrl: APP_URL,
    secret: randomBytes(32).toString("hex"),
    testOauthUrl: oauth.url,
  };
  auth = createAuth(options);
});

afterAll(async () => {
  await Promise.all([oauth.stop(), pool.end(), owner.end(), runtime.end()]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function rows<T extends object>(sql: string, values: unknown[] = []) {
  return (await pool.query<T>(sql, values)).rows;
}

function person() {
  const id = randomUUID();
  return { id, name: `Ada ${id}`, email: `${id}@example.com` };
}
type Person = ReturnType<typeof person>;

// createAuth's instance, or a control made with betterAuth() itself.
type Instance = {
  api: Auth["api"];
  handle: (request: Request) => Promise<Response>;
};

// An instance whose options differ in one place from the app's, for a control.
function control(changed: object, base: AuthOptions = options): Instance {
  const instance = betterAuth({ ...authOptions(base), ...changed });
  return {
    api: instance.api as unknown as Instance["api"],
    handle: instance.handler,
  };
}

const cookiePairs = (headers: Headers) =>
  headers.getSetCookie().map((cookie) => cookie.split(";")[0]);

// Up to the provider's redirect back to the app: the callback's address, and the
// state cookie that the browser would send with it. startSignIn() returns only
// the address, and outside Next.js nothing sets the cookie.
async function approve(who: Person, instance: Instance = auth) {
  const started = await instance.api.signInSocial({
    body: {
      provider: "test",
      callbackURL: "/dashboard",
      errorCallbackURL: "/sign-in",
    },
    returnHeaders: true,
  });
  const authorize = new URL(started.response.url!);
  const approved = await fetch(`${oauth.url}/authorize`, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({
      ...who,
      redirect_uri: authorize.searchParams.get("redirect_uri")!,
      state: authorize.searchParams.get("state")!,
    }),
  });
  return {
    callback: approved.headers.get("location")!,
    cookie: cookiePairs(started.headers).join("; "),
  };
}

// Where a redirect goes, without the app's origin.
function target(response: Response) {
  const url = new URL(response.headers.get("location")!, APP_URL);
  return url.origin === APP_URL ? url.pathname + url.search : url.href;
}

async function finish(
  { callback, cookie }: { callback: string; cookie: string },
  instance: Instance = auth,
) {
  const response = await instance.handle(
    new Request(callback, { headers: { cookie } }),
  );
  const session = cookiePairs(response.headers).find((pair) =>
    pair.startsWith(`${SESSION_COOKIE}=`),
  );
  return { response, to: target(response), cookie: session ?? "" };
}

async function signIn(who: Person, instance: Instance = auth) {
  return finish(await approve(who, instance), instance);
}

const withCookie = (cookie: string) => new Headers({ cookie });

const users = (who: Person) =>
  rows<{ id: string }>('select id from auth."user" where email = $1', [
    who.email,
  ]);
const accounts = (who: Person) =>
  rows<{
    provider_id: string;
    access_token: string | null;
    refresh_token: string | null;
    id_token: string | null;
  }>(
    `select a.provider_id, a.access_token, a.refresh_token, a.id_token
     from auth.account a join auth."user" u on u.id = a.user_id
     where u.email = $1 order by a.provider_id`,
    [who.email],
  );
const sessions = (who: Person) =>
  rows<{ token: string; active_organization_id: string; xmin: string }>(
    `select s.xmin::text, s.* from auth.session s
     join auth."user" u on u.id = s.user_id
     where u.email = $1 order by s.created_at`,
    [who.email],
  );
// The workspaces that a user is a member of.
const workspaces = (who: Person) =>
  rows<{ id: string; name: string; slug: string; role: string }>(
    `select o.id, o.name, o.slug, m.role from auth.organization o
     join auth.member m on m.organization_id = o.id
     join auth."user" u on u.id = m.user_id
     where u.email = $1`,
    [who.email],
  );
// Workspaces without a member, of those that ensureWorkspace made: it alone
// gives one its own id as the slug.
const abandoned = () =>
  rows(
    `select o.id from auth.organization o where o.slug = o.id::text
     and not exists (select from auth.member where organization_id = o.id)`,
  );

// A trigger that makes a statement on one table fail, until the test ends or the
// returned function is called.
async function refuse(
  event: "insert" | "delete",
  table: "account" | "session",
  when: string,
  message = "'refused by the test'",
) {
  const name = `refuse_${randomBytes(8).toString("hex")}`;
  const row = event === "insert" ? "new" : "old";
  await owner.query(`
    create function auth.${name}() returns trigger language plpgsql
      as $$ begin raise exception '%', ${message}; end $$;
    create trigger ${name} before ${event} on auth.${table}
      for each row when (${row}.${when}) execute function auth.${name}()`);
  const remove = async () => {
    await owner.query(`drop function if exists auth.${name}() cascade`);
  };
  onTestFinished(remove);
  return remove;
}

describe("what is reachable", () => {
  type Endpoint = { path?: string; options: { method?: string | string[] } };

  const send = (path: string, method: string, cookie: string, body?: unknown) =>
    auth.handle(
      new Request(`${APP_URL}${path}`, {
        method,
        headers: {
          cookie,
          origin: APP_URL,
          "content-type": "application/json",
        },
        body: ["GET", "HEAD"].includes(method)
          ? undefined
          : JSON.stringify(body ?? {}),
      }),
    );

  it("51: every other endpoint of Better Auth is closed", async () => {
    const who = person();
    const { cookie } = await signIn(who);
    const [before] = await workspaces(who);
    const endpoints = (Object.values(auth.api) as unknown as Endpoint[]).filter(
      (endpoint) => endpoint.path,
    );
    const paths = endpoints.map((endpoint) => endpoint.path);
    expect(endpoints.length).toBeGreaterThan(40);
    expect(paths).toContain("/organization/update");
    expect(paths).toContain("/organization/set-active");
    // A working session, so that a request that got through could do harm.
    expect(await auth.readSession(withCookie(cookie))).not.toBeNull();

    const bodies: Record<string, unknown> = {
      "/organization/update": {
        organizationId: before.id,
        data: { slug: "admin" },
      },
      "/organization/set-active": { organizationId: null },
    };
    const open = ["/callback/:id", "/error"];
    for (const { path, options: endpoint } of endpoints) {
      if (open.includes(path!)) {
        continue;
      }
      const concrete = `/api/auth${path!.replace(/:\w+/g, "test")}`;
      for (const method of [endpoint.method ?? "GET"].flat()) {
        const verb = method === "*" ? "GET" : method;
        const response = await send(concrete, verb, cookie, bodies[path!]);

        expect([404, 405], `${verb} ${concrete}`).toContain(response.status);
      }
    }

    expect(await workspaces(who)).toEqual([before]);
    const [session] = await sessions(who);
    expect(session.active_organization_id).toBe(before.id);
  });

  it.each([
    "/api/auth/callback/test/",
    "/api/auth/callback/Test",
    "/api/auth/Callback/test",
    "/API/auth/callback/test",
    "/api/auth/callback%2Ftest",
    "/api/auth%2Fcallback%2Ftest",
    "/api/auth/callback/unknown",
    "/api/auth/callback/test/more",
    "/api/auth/callback",
    "/api/auth/error/",
    "/api/auth/Error",
    "/api/auth/error/more",
    "/api/auth",
  ])("51: the near miss %s is 404", async (path) => {
    const response = await send(`${path}?code=a&state=b`, "GET", "");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe(
      "application/problem+json",
    );
  });

  it.each(["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
    "51: %s on an open path is 405 with Allow: GET",
    async (method) => {
      for (const path of ["/api/auth/callback/test", "/api/auth/error"]) {
        const response = await send(path, method, "");

        expect(response.status, path).toBe(405);
        expect(response.headers.get("allow"), path).toBe("GET");
        expect(response.headers.get("content-type"), path).toBe(
          "application/problem+json",
        );
      }
    },
  );

  it("51: control, a GET to a real callback does sign in", async () => {
    const who = person();

    const { to, cookie } = await signIn(who);

    expect(to).toBe("/dashboard");
    expect(await auth.readSession(withCookie(cookie))).not.toBeNull();
  });
});

describe("sign-in", () => {
  it("52: the session cookie", async () => {
    const { response } = await signIn(person());

    const cookie = response.headers
      .getSetCookie()
      .find((line) => line.startsWith(`${SESSION_COOKIE}=`))!;
    const attributes = cookie
      .split(";")
      .slice(1)
      .map((part) => part.trim().toLowerCase());
    expect(attributes).toEqual(
      expect.arrayContaining(["secure", "httponly", "samesite=lax", "path=/"]),
    );
    expect(attributes.filter((a) => a.startsWith("domain"))).toEqual([]);
  });

  // A copy in a second cookie would outlive the session (ADR 6).
  it("52: the callback leaves the session cookie and no other", async () => {
    const { response } = await signIn(person());

    const kept = response.headers
      .getSetCookie()
      .filter((line) => !/; max-age=0(;|$)/i.test(line))
      .map((line) => line.split("=")[0]);
    expect(kept).toEqual([SESSION_COOKIE]);
  });

  it("the session holds the user and their workspace, and no token", async () => {
    const who = person();
    const { cookie } = await signIn(who);
    const [user] = await users(who);
    const [workspace] = await workspaces(who);

    expect(await auth.readSession(withCookie(cookie))).toStrictEqual({
      user: { id: user.id, name: who.name, email: who.email },
      workspace: { id: workspace.id, name: who.name },
    });
    expect(workspace).toMatchObject({ slug: workspace.id, role: "owner" });
  });

  it("startSignIn gives the provider's address", async () => {
    const url = new URL(await auth.startSignIn("test"));

    expect(url.origin + url.pathname).toBe(`${oauth.url}/authorize`);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${APP_URL}/api/auth/callback/test`,
    );
    await expect(auth.startSignIn("github")).rejects.toThrow(
      "Sign-in could not be started.",
    );
  });

  it("53: 20 calls in parallel make one workspace", async () => {
    const who = person();
    await pool.query('insert into auth."user" (name, email) values ($1, $2)', [
      who.name,
      who.email,
    ]);
    const [user] = await users(who);
    const wide = createPool(logins.app_auth, { max: 20 });
    onTestFinished(() => wide.end());

    const ids = await Promise.all(
      Array.from({ length: 20 }, () => ensureWorkspace(wide, user.id)),
    );

    expect(new Set(ids).size).toBe(1);
    expect(await workspaces(who)).toEqual([
      { id: ids[0], name: who.name, slug: ids[0], role: "owner" },
    ]);
    expect(
      await rows("select from auth.organization where name = $1", [who.name]),
    ).toHaveLength(1);
    expect(await abandoned()).toEqual([]);
  });

  it("53: an unknown user is refused and leaves nothing behind", async () => {
    const unknown = randomUUID();

    await expect(ensureWorkspace(pool, unknown)).rejects.toThrow(
      "ensureWorkspace: there is no such user",
    );
    expect(
      await rows("select from auth.member where user_id = $1", [unknown]),
    ).toEqual([]);
    expect(await abandoned()).toEqual([]);
  });

  it("54: parallel first sign-ins of one user leave one workspace", async () => {
    const who = person();
    const approved = await Promise.all([
      approve(who),
      approve(who),
      approve(who),
    ]);

    const results = await Promise.all(approved.map((each) => finish(each)));

    for (const { to } of results) {
      expect(to).toMatch(/^\/dashboard$|^\/sign-in\?error=/);
    }
    expect(results.map(({ to }) => to)).toContain("/dashboard");
    expect(await users(who)).toHaveLength(1);
    expect(await workspaces(who)).toHaveLength(1);
    expect(
      await rows("select from auth.organization where name = $1", [who.name]),
    ).toHaveLength(1);
    expect(await abandoned()).toEqual([]);
    expect((await signIn(who)).to).toBe("/dashboard");
  });

  it("55: no provider token is stored", async () => {
    const who = person();
    const before = oauth.issued.length;

    await signIn(who);
    const first = await accounts(who);
    await signIn(who);

    const none = { access_token: null, refresh_token: null, id_token: null };
    expect(first).toEqual([{ provider_id: "test", ...none }]);
    expect(await accounts(who)).toEqual(first);
    // Control: the provider did hand out three tokens, both times.
    const handedOut = oauth.issued.slice(before);
    expect(handedOut).toHaveLength(2);
    for (const tokens of handedOut) {
      expect(tokens).toEqual({
        access_token: expect.stringMatching(/.{16}/),
        refresh_token: expect.stringMatching(/.{16}/),
        id_token: expect.stringMatching(/.{16}/),
      });
    }
  });

  // createAuth has one provider so far, so the stored account is renamed: the
  // next sign-in is then the same email over a second provider.
  async function signedUpElsewhere() {
    const who = person();
    await signIn(who);
    await pool.query(
      `update auth.account a set provider_id = 'other' from auth."user" u
       where u.id = a.user_id and u.email = $1`,
      [who.email],
    );
    return who;
  }

  it("56: a second provider with the same email is refused", async () => {
    const who = await signedUpElsewhere();

    const { to, cookie } = await signIn(who);

    expect(to).toBe("/sign-in?error=account_not_linked");
    expect(cookie).toBe("");
    expect(await users(who)).toHaveLength(1);
    expect(await accounts(who)).toMatchObject([{ provider_id: "other" }]);
  });

  it("56: control, with implicit linking the same steps link it", async () => {
    const who = await signedUpElsewhere();
    const linking = control({
      account: {
        ...authOptions(options).account,
        accountLinking: { disableImplicitLinking: false },
      },
    });

    const { to } = await signIn(who, linking);

    expect(to).toBe("/dashboard");
    expect(await accounts(who)).toMatchObject([
      { provider_id: "other" },
      { provider_id: "test" },
    ]);
  });

  // Better Auth finds a person by these two columns and throws on a second
  // match, so two such rows would lock that person out.
  it("the database refuses a second account with the same identity", async () => {
    const who = person();
    await signIn(who);

    const second = pool.query(
      `insert into auth.account (account_id, provider_id, user_id)
       select a.account_id, a.provider_id, a.user_id
       from auth.account a join auth."user" u on u.id = a.user_id
       where u.email = $1`,
      [who.email],
    );

    await expect(second).rejects.toMatchObject({
      code: "23505",
      constraint: "account_provider_id_account_id_unique",
    });
    expect(await accounts(who)).toHaveLength(1);
  });
});

describe("the session", () => {
  async function signedIn() {
    const who = person();
    const { cookie } = await signIn(who);
    return { who, cookie, headers: withCookie(cookie) };
  }

  const setSession = (who: Person, change: string) =>
    pool.query(
      `update auth.session s set ${change} from auth."user" u
       where u.id = s.user_id and u.email = $1`,
      [who.email],
    );

  it("57: ends 7 days after the sign-in", async () => {
    const { who } = await signedIn();

    const [row] = await rows<{ days: string }>(
      `select round(extract(epoch from s.expires_at - now()) / 3600) / 24 as days
       from auth.session s join auth."user" u on u.id = s.user_id
       where u.email = $1`,
      [who.email],
    );

    expect(Number(row.days)).toBe(7);
  });

  it("57: a read does not write, also after two days", async () => {
    const { who, headers } = await signedIn();
    await setSession(
      who,
      `created_at = now() - interval '2 days',
       updated_at = now() - interval '2 days',
       expires_at = now() + interval '5 days'`,
    );
    const before = await sessions(who);

    expect(await auth.readSession(headers)).not.toBeNull();
    expect(await sessions(who)).toEqual(before);
  });

  it("57: an expired session is none", async () => {
    const { who, headers } = await signedIn();
    await setSession(who, "expires_at = now() - interval '1 second'");

    expect(await auth.readSession(headers)).toBeNull();
  });

  it("57: a deleted session is none", async () => {
    const { who, headers } = await signedIn();
    expect(await auth.readSession(headers)).not.toBeNull();
    await pool.query("delete from auth.session where token = $1", [
      (await sessions(who))[0].token,
    ]);

    expect(await auth.readSession(headers)).toBeNull();
  });

  it("57: a changed token is none", async () => {
    const { cookie } = await signedIn();
    const at = SESSION_COOKIE.length + 1;
    const changed =
      cookie.slice(0, at) +
      (cookie[at] === "a" ? "b" : "a") +
      cookie.slice(at + 1);

    expect(await auth.readSession(withCookie(changed))).toBeNull();
  });

  it("57: a cookie signed with another secret is none", async () => {
    const { headers } = await signedIn();
    const other = createAuth({
      ...options,
      secret: randomBytes(32).toString("hex"),
    });

    expect(await other.readSession(headers)).toBeNull();
    expect(await auth.readSession(headers)).not.toBeNull();
  });

  it("57: after sign-out the old cookie is none", async () => {
    const { who, headers } = await signedIn();

    await auth.endSession(headers);

    expect(await auth.readSession(headers)).toBeNull();
    expect(await sessions(who)).toEqual([]);
  });

  it("57: sign-out fails when the session cannot be deleted", async () => {
    const { who, headers } = await signedIn();
    const [user] = await users(who);
    await refuse("delete", "session", `user_id = '${user.id}'`);
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(auth.endSession(headers)).rejects.toThrow("Sign-out failed.");
    expect(await auth.readSession(headers)).not.toBeNull();
  });

  it("a session that names another user's workspace is none", async () => {
    const { who, headers } = await signedIn();
    const other = await signedIn();
    const [workspace] = await workspaces(other.who);
    await setSession(who, `active_organization_id = '${workspace.id}'`);

    expect(await auth.readSession(headers)).toBeNull();
    // Control: its own user does see that workspace.
    expect(await auth.readSession(other.headers)).toMatchObject({
      workspace: { id: workspace.id },
    });
  });

  it("58: the database refuses a session without a workspace", async () => {
    const { who } = await signedIn();
    const [user] = await users(who);

    await expect(
      pool.query(
        `insert into auth.session (token, user_id, expires_at)
         values ($1, $2, now() + interval '1 day')`,
        [randomUUID(), user.id],
      ),
    ).rejects.toMatchObject({
      code: "23502",
      column: "active_organization_id",
    });
  });

  it("58: the database refuses a second membership", async () => {
    const { who } = await signedIn();
    const [user] = await users(who);
    const [second] = await rows<{ id: string }>(
      `insert into auth.organization (name, slug) values ('Test', $1)
       returning id`,
      [randomUUID()],
    );

    await expect(
      pool.query(
        `insert into auth.member (organization_id, user_id, role)
         values ($1, $2, 'owner')`,
        [second.id, user.id],
      ),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "member_user_id_unique",
    });
  });
});

describe("what is logged", () => {
  // Everything written to stdout, stderr or console, from now on.
  function capture() {
    let output = "";
    const add = (text: unknown) => {
      output += `${text}\n`;
    };
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) =>
        add(format(...args)),
      );
    }
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation((chunk) => {
        add(chunk);
        return true;
      });
    }
    return () => output;
  }

  // app_runtime has no right on auth, so every query of this instance fails.
  async function readAsRuntime() {
    const who = person();
    const { cookie } = await signIn(who);
    const [{ token }] = await sessions(who);
    return { who, token, headers: withCookie(cookie) };
  }

  it("59: a failed read of a session logs its SQLSTATE and no value", async () => {
    const { who, token, headers } = await readAsRuntime();
    const broken = createAuth({ ...options, pool: runtime });
    const output = capture();

    const error = await broken.readSession(headers).then(
      () => undefined,
      (reason: Error) => reason,
    );

    expect(error?.message).toBe("The session could not be read.");
    expect(error).not.toHaveProperty("cause");
    expect(output()).toContain("sign-in: error, SQLSTATE 42501");
    for (const secret of [token, who.email, options.secret]) {
      expect(output()).not.toContain(secret);
    }
  });

  it("59: control, Better Auth's own logger shows the session token", async () => {
    const { token, headers } = await readAsRuntime();
    const own = control({ logger: undefined }, { ...options, pool: runtime });
    const output = capture();

    await expect(own.api.getSession({ headers })).rejects.toThrow();

    expect(output()).toContain(token);
  });

  // Postgres refuses a NUL in text, when the email is already in the statement.
  const nulName = () => {
    const who = person();
    return { ...who, name: "Ada\u0000Example" };
  };

  it("59: a failed sign-up logs no value", async () => {
    const who = nulName();
    const approved = await approve(who);
    const output = capture();

    const { to } = await finish(approved);

    expect(to).toBe("/sign-in?error=unable_to_create_user");
    expect(await users(who)).toEqual([]);
    expect(output()).toContain("sign-in: error, SQLSTATE 22021");
    for (const secret of [who.email, options.secret]) {
      expect(output()).not.toContain(secret);
    }
  });

  it("59: control, Better Auth's own logger shows the email", async () => {
    const own = control({ logger: undefined });
    const who = nulName();
    const approved = await approve(who, own);
    const output = capture();

    await finish(approved, own);

    expect(output()).toContain(who.email);
  });

  // An error that Better Auth does not catch itself: the insert of the session
  // fails, and Postgres repeats the token in its message.
  async function failingSession(instance?: Instance) {
    const who = person();
    await signIn(who);
    const [user] = await users(who);
    await refuse(
      "insert",
      "session",
      `user_id = '${user.id}'`,
      "'refused token ' || new.token",
    );
    const approved = await approve(who, instance);
    const output = capture();
    const { to } = await finish(approved, instance).catch(() => ({ to: "" }));
    return { who, user, to, output: output() };
  }

  it("59: an error that Better Auth lets through logs no value", async () => {
    const { who, user, to, output } = await failingSession();

    expect(to).toBe("/sign-in?error=unexpected");
    expect(output).toContain("sign-in: error, SQLSTATE P0001");
    for (const value of ["refused token", "insert into", user.id, who.email]) {
      expect(output).not.toContain(value);
    }
  });

  it("59: control, without onAPIError.throw the router prints the query", async () => {
    const printing = control({
      onAPIError: { ...authOptions(options).onAPIError, throw: false },
    });

    const { output } = await failingSession(printing);

    expect(output).toContain("SERVER_ERROR");
    expect(output).toContain("refused token");
  });
});

describe("a callback that is not ours", () => {
  const refused = /^\/sign-in\?error=state_(mismatch|not_found)$/;

  it("60: without the state cookie, no session", async () => {
    const who = person();
    const { callback } = await approve(who);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await finish({ callback, cookie: "" });

    expect(result.to).toMatch(refused);
    expect(result.cookie).toBe("");
    expect(await users(who)).toEqual([]);
  });

  it("60: with another state, no session", async () => {
    const who = person();
    const { callback, cookie } = await approve(who);
    const url = new URL(callback);
    url.searchParams.set("state", "forged");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await finish({ callback: url.href, cookie });

    expect(result.to).toMatch(refused);
    expect(result.cookie).toBe("");
    expect(await users(who)).toEqual([]);
  });

  it.each([
    ["account_not_linked", "/sign-in?error=account_not_linked"],
    ["<script>", "/sign-in"],
    ["UPPER", "/sign-in"],
    ["a b", "/sign-in"],
    ["https://evil.example", "/sign-in"],
    ["", "/sign-in"],
  ])("60: GET /api/auth/error?error=%s goes to %s", async (error, to) => {
    const response = await auth.handle(
      new Request(
        `${APP_URL}/api/auth/error?error=${encodeURIComponent(error)}`,
      ),
    );

    expect(response.status).toBe(302);
    expect(target(response)).toBe(to);
  });
});

describe("half a sign-up", () => {
  // The insert into account fails once, during a first sign-up.
  async function failedOnce(instance?: Instance) {
    const who = person();
    const remove = await refuse(
      "insert",
      "account",
      `account_id = '${who.id}'`,
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await signIn(who, instance);
    await remove();
    expect(first.to).toContain("/sign-in?error=");
    return who;
  }

  it("78: leaves no user, and the next sign-in works", async () => {
    const who = await failedOnce();

    expect(await users(who)).toEqual([]);
    expect((await signIn(who)).to).toBe("/dashboard");
  });

  it("78: control, without the transaction the person is locked out", async () => {
    const split = control({ database: authDatabase(pool, false) });

    const who = await failedOnce(split);

    expect(await users(who)).toHaveLength(1);
    expect((await signIn(who, split)).to).toBe(
      "/sign-in?error=account_not_linked",
    );
  });
});
