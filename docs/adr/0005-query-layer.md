# ADR 5 · Query layer

Status: Accepted · December 24, 2026 (owner decision: Drizzle over TCP `pg`).
If the CI tests in step 1.1, Part B fail with `set_config(..., true)`, this ADR
goes back to Proposed. The first run there uses `false` and must fail.

## Context
Row-level security depends on tenant context that is local to one transaction:
each request opens a transaction and calls
`set_config('app.tenant_id', <id>, true)`. A session-level `SET` on a pooled
connection would leak one tenant's context into the next request that reuses the
connection. That needs an interactive transaction. Neon's HTTP driver runs only
single queries and non-interactive batches (F21), so the choice was between
Neon's WebSocket `Pool` and TCP `pg`.

## Decision
Tenant queries use Drizzle over TCP `pg`: `drizzle-orm/node-postgres` on a `pg`
`Pool`. `withTenant(tenantId, fn)` opens a transaction, sets the context with
`set_config(..., true)` and hands one transaction handle to repository functions.
`neon-http` stays forbidden.

Why TCP `pg` and not the WebSocket `Pool`:
- Neon recommends `pg` on Vercel Fluid compute.
- CI's Postgres is reached over TCP, so CI tests the driver production uses.

## Evidence
Tested by the tech lead on December 24, 2026, on a throwaway copy of 61ff658
(Node 26.13.1, Postgres 18.7, drizzle-orm 0.45.4, pg 8.23.1, @types/pg 8.23.1,
server-only 0.0.1):
- On a pool of 1, with the same backend pid throughout, the setting was null
  before the transaction, the tenant id inside it, and an empty string, not null,
  after it. It was also gone after a rollback. The empty string is why the
  policies need `nullif(current_setting('app.tenant_id', true), '')`.
- 50 parallel tenants on a pool of 5 each saw only their own id.
- Control: `set_config(..., false)` leaked to the next query on that connection.
  Changing `true` to `false` in `withTenant` made the tests fail.
- On a pool of 1 without a guard, tenant A's leftover `tx` ran inside tenant B's
  transaction and saw B. So did a query builder made from it earlier, and a
  `Promise.all` branch that outlived a failed one. With the guard, a Proxy of the
  client that rejects queries once the transaction has settled, all three rejected
  and every other case still passed.
- The four packages installed under our supply-chain settings with no build
  scripts. `pnpm audit` was clean and `pnpm check` passed.

Tested on Neon (Postgres 18) by the owner on December 25, 2026, in step 1.2, as
`app_runtime`, which belongs to no role:
- `tests/integration/with-tenant.test.ts` on the direct string: 12 passed (12).
- The same file on the pooled string: 7 passed, 5 skipped (12). These were tests
  6, 7, 10 and 14 to 16; both tests numbered 14 ran.

The pooled run did not cover tests 3 to 5 and 17 (two tests are numbered 17).
They need one fixed connection, so they ran only on the direct string. That
includes the checks that a tenant id is gone once its transaction ends (tests 3
and 4). Tests 3 and 4 also passed 15 of 15 runs through a local PgBouncer in
transaction mode (tech lead, December 26, 2026).

The app will use Neon's pooled connection string with a small pool. Migrations
will use the direct string; the first migration, from step 1.3, ran on Neon over
the direct string on December 29, 2026. Neon's docs, read by the tech lead on
December 24, 2026, make pooled connections the default for web apps, say that
`set_config(..., true)` works on them, and keep direct
ones for migrations and `pg_dump`. The page on connection methods (Sources) warns
against client-side pooling on top of a pooled connection, so the pool stays
small (INFERENCE).

## Main alternative
Neon's WebSocket `Pool` for the driver; Prisma interactive transactions for the
query layer.

## Revisit if
Neon shows the setting missing inside a transaction or still there after it, or
one tenant reading another's id, on either connection string.

## Confidence
High for the transaction pattern, on plain Postgres and on Neon.

## Sources
- `docs/specs/1.1.md`: the tests that repeat this evidence in CI
- `docs/review iteration 1.md`, ADR table row 5; "Multi-tenancy and Row-Level Security", rules 3 and 5; F21; Q3
- `docs/Iteration 2 cross-check.md` (Neon serverless driver)
- [PostgreSQL: SET](https://www.postgresql.org/docs/19/sql-set.html)
- [Neon: Choosing your connection method](https://neon.com/docs/connect/choose-connection), section "Deploying to Vercel or Cloudflare with platform pooling?", read by the tech lead on Dec 24, 2026
