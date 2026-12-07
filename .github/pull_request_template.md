## What
Step <id> · Closes #<issue>

## How this works
(the explainer's note)

## Tests
- Acceptance tests from the spec, each marked pass
- Tests added

## Risk
Touches a migration, src/server/, proxy.ts, the webhook handler, tests/security/,
.claude/, .github/, a pnpm settings file (pnpm-workspace.yaml, .npmrc,
.pnpmfile.cjs, .pnpmfile.mjs), or what decides what the checks cover (an ESLint,
TypeScript, Vitest, Vite, Playwright, Prettier or knip config, .prettierignore,
.gitignore at any depth, or package.json's prettier, knip, eslintConfig,
packageManager, devEngines or engines keys)?
Name which, or write "none".

## Reviewer verdict
(link to the reviewer's comment)

## Skipped or deferred
