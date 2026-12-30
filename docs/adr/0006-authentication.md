# ADR 6 · Authentication

Status: Accepted · November 23, 2026. Step 1.4 settled the endpoints, the tables
and the sessions on December 29, 2026.

## Context
Hand-rolled auth is a common source of gaps, and a correct integration of a
maintained library is a stronger portfolio signal than a homemade one. Auth.js
has been maintained by the Better Auth team since September 22, 2025, and that
announcement recommends that new projects start with Better Auth.

Better Auth does more than this app needs, and its defaults make all of it public
(Evidence, 1). So this ADR also says what stays closed.

## Decision
Better Auth with database sessions.

**What is reachable**
- The Route Handler at `/api/auth/[...all]` answers two requests, matched exactly:
  `GET /api/auth/callback/<provider>`, for a provider that is configured, and
  `GET /api/auth/error`. Everything else gets 404 or 405 and never reaches Better
  Auth.
- Sign-in and sign-out are Server Actions, which call Better Auth on the server.
  They are the only Server Actions that do not call `requireWorkspace()` (ADR 4).
- Server Components and Server Actions read the session on the server, through
  `src/server/auth/`.

**Who can sign in**
- Sign-in with GitHub and Google only, no passwords and no email in release 1
  (ADR 10). Step 1.8 adds them.
- A test provider serves local runs and CI (step 1.4). It lets anyone be any user,
  so the app refuses it unless both the app and the provider are on `localhost`.
  Previews therefore have no sign-in; step 1.8 decides whether they get one.
- No implicit linking: a second provider with the same email is refused, not joined
  to the account that has it.
- OAuth tokens are not stored. The app calls neither GitHub nor Google after the
  sign-in, so it has no use for them.

**Workspace and session**
- The organization plugin puts the active workspace on the session. A transaction of
  our own, not the plugin's endpoint, creates one workspace per user at the first
  sign-in. One owner per workspace in release 1.
- The database allows one membership per user and no session without a workspace.
- A session lasts 7 days from the sign-in and is not extended. Every read asks the
  database: no copy of the session is kept in a cookie.
- HttpOnly, Secure, `SameSite=Lax` session cookie with the `__Host-` prefix, on the
  app hostname only (ADR 3). Never tokens in `localStorage`.
- A cookie check in `proxy.ts` does not validate a session. Every other protected
  Server Action and Route Handler validates on the server through
  `requireWorkspace()`.

**Tables**
- They are in a schema of their own, `auth`, outside RLS, because sign-in has to find
  a user before there is a tenant.
- Only `src/server/auth/` queries them, with a login of its own, `app_auth`, which has
  rights on `auth` and nowhere else. `app_runtime` has none there.

## Evidence
Tested by the tech lead on December 29, 2026: better-auth 1.7.32, a production build
of Next.js 16.4.6 with Cache Components, Postgres 18.7, Chrome 158.

1. By default 52 endpoints are public. With `/organization/update`, a signed-in user
   changed their workspace's slug to `admin`, and they could set the active workspace
   to null.
2. As Server Actions, sign-in and sign-out worked, and the Route Handler needed only
   the two requests above.
3. The plugin's `createOrganization` is not atomic: parallel first sign-ins left
   organizations without a member. The transaction, which locks the user's row first,
   left none.
4. Better Auth stores OAuth tokens as plain text.
5. With implicit linking off, the same email over a second provider ended in
   `account_not_linked`, without a second user or account.
6. Without session refresh, rendering a page writes nothing. An expired, deleted or
   forged session, and the old cookie after sign-out, all gave no session.

## Main alternative
Passport plus your own session code.

## Revisit if
- The project is purely for learning auth internals.
- A feature needs GitHub's or Google's API, and so a stored token.
- A workspace gets a second member (after release 1).

## Consequences
- Users sign in again every 7 days, also when they are active.
- Someone who signed up with GitHub cannot use Google with the same email. The
  sign-in page says so.
- Two first sign-ins of a new user at the same moment: one of them can fail once. It
  ends on the sign-in page with a message, and the next try works.
- An update of Better Auth can add endpoints. They stay closed, because the Route
  Handler lists what is open, not what is closed.

## Sources
- `docs/specs/1.4.md`: the tests that repeat this evidence in CI
- `docs/review iteration 1.md`, ADR table row 6 and its reasoning; Q2
- `docs/Playbook.md`, steps 1.4 and 1.8
- [Better Auth: Auth.js is now part of Better Auth](https://better-auth.com/blog/authjs-joins-better-auth)
- [Better Auth: Next.js integration](https://www.better-auth.com/docs/integrations/next)
- [Better Auth: Organization plugin](https://better-auth.com/docs/plugins/organization)
