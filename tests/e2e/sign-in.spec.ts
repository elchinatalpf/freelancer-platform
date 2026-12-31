// Sign-up, sign-in and sign-out in Chromium against the production build, through
// the fake OAuth server: acceptance tests 66 to 72 of docs/specs/1.4.md.
import { randomUUID } from "node:crypto";
import {
  type APIRequestContext,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

const APP = "http://localhost:3100"; // the baseURL of playwright.config.ts
const SESSION_COOKIE = "__Host-app.session_token";
const PROVIDER_BUTTON = "Sign in with the test provider";
const GENERAL = "Signing in did not work. Please try again.";

// The database lives as long as the run, so each test brings its own user.
function person() {
  const id = randomUUID();
  return { id, name: `Ada ${id.slice(0, 8)}`, email: `${id}@example.com` };
}
type Person = ReturnType<typeof person>;

// The fake provider's form.
async function approve(page: Page, who: Person) {
  await page.getByLabel("Id").fill(who.id);
  await page.getByLabel("Name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByRole("button", { name: "Continue" }).click();
}

async function signIn(page: Page, who: Person) {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: PROVIDER_BUTTON }).click();
  await approve(page, who);
  await expect(page).toHaveURL("/dashboard");
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");
}

const workspaceId = async (page: Page) =>
  (await page.getByTestId("workspace-id").textContent())!;

// What a request with nothing but this cookie gets from /dashboard.
async function dashboardBody(request: APIRequestContext, cookie: string) {
  const response = await request.get("/dashboard", { headers: { cookie } });
  return response.text();
}

async function sessionCookie(context: BrowserContext) {
  const cookie = (await context.cookies()).find(
    (each) => each.name === SESSION_COOKIE,
  );
  return cookie!;
}

test("66: a visitor signs up and gets a workspace", async ({ page }) => {
  const who = person();
  await page.goto("/dashboard");
  await expect(page).toHaveURL("/sign-in");

  await signIn(page, who);

  await expect(page.locator("dd")).toHaveText([
    who.name,
    who.email,
    who.name,
    /^[0-9a-f-]{36}$/,
  ]);
});

test("67: sign-out ends the session, and the workspace stays", async ({
  page,
}) => {
  const who = person();
  await signIn(page, who);
  const first = await workspaceId(page);

  await signOut(page);
  await page.goto("/dashboard");
  await expect(page).toHaveURL("/sign-in");

  await signIn(page, who);
  expect(await workspaceId(page)).toBe(first);
});

test("68: the cookie from before the sign-out shows nothing", async ({
  page,
  context,
  request,
}) => {
  const who = person();
  await signIn(page, who);
  const id = await workspaceId(page);
  const { name, value } = await sessionCookie(context);
  const cookie = `${name}=${value}`;

  // Control: before the sign-out, this request gets both.
  const before = await dashboardBody(request, cookie);
  expect(before).toContain(who.name);
  expect(before).toContain(id);

  await signOut(page);

  const after = await dashboardBody(request, cookie);
  expect(after).not.toContain(who.name);
  expect(after).not.toContain(id);
});

test("69: two users have two workspaces", async ({ browser }) => {
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, person());
    ids.push(await workspaceId(page));
    await context.close();
  }

  expect(ids[0]).not.toBe(ids[1]);
});

test("70: the browser keeps the session cookie for this host only", async ({
  page,
  context,
}) => {
  await signIn(page, person());

  // A domain without a leading dot is the host alone.
  expect(await sessionCookie(context)).toMatchObject({
    domain: "localhost",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
  });
});

test("71: the sign-in page explains a refused second provider", async ({
  page,
}) => {
  await page.goto("/sign-in?error=account_not_linked");

  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "This email address already has an account with another provider. Sign in with that one.",
  );
});

test("71: any other code gets the general sentence", async ({ page }) => {
  await page.goto("/sign-in?error=some_unknown_code");

  await expect(page.getByRole("main").getByRole("alert")).toHaveText(GENERAL);
  await expect(page.getByRole("main")).not.toContainText("some_unknown_code");
});

// Every request of the page that does not go to the app.
function requestsElsewhere(page: Page) {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== APP) {
      urls.push(request.url());
    }
  });
  return urls;
}

// React puts back what changed in a form before it hydrated, so a test that
// changes the form first waits until React has taken it over. If React ever
// renames this key, the wait fails: it cannot pass by mistake.
async function hydrated(element: Locator) {
  await expect
    .poll(() =>
      element.evaluate((node) =>
        Object.keys(node).some((key) => key.startsWith("__reactProps$")),
      ),
    )
    .toBe(true);
}

test("72: an unknown provider in the form leads nowhere", async ({ page }) => {
  const elsewhere = requestsElsewhere(page);
  await page.goto("/sign-in");
  const field = page.locator('input[name="provider"]');
  await hydrated(field);
  await field.evaluate((input: HTMLInputElement) => {
    input.value = "github";
  });

  await page.getByRole("button", { name: PROVIDER_BUTTON }).click();

  await expect(page).toHaveURL("/sign-in?error=unexpected");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(GENERAL);
  expect(elsewhere).toEqual([]);
});

test("72: the form cannot choose where the sign-in leads", async ({ page }) => {
  const elsewhere = requestsElsewhere(page);
  await page.goto("/sign-in");
  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: PROVIDER_BUTTON }) });
  await hydrated(form);
  await form.evaluate((element: HTMLFormElement) => {
    for (const name of ["callbackURL", "errorCallbackURL"]) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = "https://example.com/";
      element.append(input);
    }
  });

  await page.getByRole("button", { name: PROVIDER_BUTTON }).click();
  await approve(page, person());

  await expect(page).toHaveURL("/dashboard");
  // Control: a request to the provider is seen.
  expect(elsewhere.length).toBeGreaterThan(0);
});

// Test 51 in the built app, where Next.js stands in front of the handler.
test("the built route answers only what is open", async ({ request }) => {
  const closed = await request.get("/api/auth/get-session");
  expect(closed.status()).toBe(404);
  expect(closed.headers()["content-type"]).toBe("application/problem+json");

  for (const method of ["HEAD", "POST", "OPTIONS"]) {
    const response = await request.fetch("/api/auth/callback/test", { method });
    expect(response.status(), method).toBe(405);
    expect(response.headers()["allow"], method).toBe("GET");
  }
});
