# Empowered Professional Platform
Multi-tenant site builder for freelancers. One Next.js 16 app at the repo root, pnpm.
Architecture decisions: docs/adr/. The current step's spec: docs/specs/<step id>.md.

## Commands
pnpm dev | pnpm check (typecheck, lint, format, knip, unit) | pnpm test:e2e
pnpm test:integration (real Postgres; not part of pnpm check)
pnpm db:generate (writes the next migration to drizzle/) | pnpm db:migrate (applies them)

## Layout
src/app/             routes: (app) dashboard and editor, (sites) public pages
src/features/<name>/ UI and Server Actions for one feature
src/server/          Data Access Layer, the only code that imports the database client
src/contracts/       zod schemas shared by forms, actions and page blocks
tests/               unit, integration (real Postgres), e2e (Playwright)
tests/security/      red-team tests; protected

## Non-negotiables
- Only src/server/ touches Postgres (import 'server-only'). Every tenant query runs
  inside withTenant() over a TCP pg Pool, never neon-http. Only src/server/auth/
  touches the schema auth, as the login app_auth (ADR 6).
- Every Server Action and Route Handler calls requireWorkspace() first, except those
  listed in ADR 4, which authenticate as ADR 4 says. tenant_id comes from the session,
  never from request input.
- Every new tenant table gets tenant_id, RLS enabled and forced, the nullif policy
  and an isolation test. Foreign keys between tenant tables and unique constraints
  include tenant_id; only the public slug is unique across tenants. The schema test
  fails otherwise.
- Validate all input with src/contracts. Server Actions return ActionResult<T>, or
  nothing if they always redirect (ADR 7); Route Handler errors are RFC 9457
  problem+json.
- No raw HTML, script or embed blocks. Rich text renders on the server.
- Never read or print .env files. Add a dependency only if the spec names it.
- Run git and gh as one plain command each: no cd, sleep, loop, pipe, && or $( ), and
  no gh api. Wait for CI with `gh pr checks <n> --watch` and a 10-minute timeout. gh
  text goes through --body-file with the literal full path of a file in reports/, which
  git ignores.
- Branches: step/<id>-<slug> for features, redteam/phase-<n> for red-team tests,
  kit/<slug> for .github/, docs/adr/ and, at any depth, .claude/, CLAUDE.md,
  CLAUDE.local.md, .mcp.json and pnpm settings (pnpm-workspace.yaml, .npmrc,
  .pnpmfile.cjs, .pnpmfile.mjs). kit/ also for what decides what the checks
  cover: ESLint, TypeScript, Vitest, Vite, Playwright, Prettier and knip configs,
  .prettierignore, .gitignore at any depth, and package.json's prettier, knip,
  eslintConfig, packageManager, devEngines and engines keys. A hook and CI enforce
  what each may edit.
- If the spec conflicts with an ADR, stop and say so. Do not work around it.

## Definition of done
pnpm check green; new behavior has tests; the spec's acceptance tests pass;
the PR body follows .github/pull_request_template.md, including "How this works".

## Working with the owner
- Project state comes from docs/Playbook.md, git and GitHub.
- The sandbox blocks installs, downloads and worktrees: give the owner a Terminal
  command. Scratch files go in the session scratchpad. Search with `git grep`.

Main session only, not subagents:
- Before a new branch: `git switch main`, `git pull --ff-only`, then branch. If it
  is not a fast-forward, stop and report.
- After opening a PR, stop until the owner says it is merged. Never merge unless the
  owner asks for that merge.
- While CI, a subagent or a push on an open PR is still running, start every message
  with "Don't merge yet" and name what is running. Say plainly when it is safe to
  merge.
- Keep docs/Playbook.md status current, with evidence. Tick gate boxes only when the
  owner says so.

## Conventions
kebab-case files, PascalCase components, camelCase functions.
Copy the patterns in src/features/workspace-profile/ (the golden slice).
