# 0-gate · Phase 0 gate fixes
Phase 0 · Model Sonnet · Branches kit/0-gate-a-guard, kit/0-gate-b-protect-paths, kit/0-gate-c-done-gate, kit/0-gate-d-db-boundary, kit/0-gate-e-sandbox (this spec's PR is kit/0-gate-fixes-spec) · Tracking issue: #51

## Goal
The Phase 0 red team found 33 ways around the project's guardrails. Each one is a failing test on `redteam/phase-0` (draft PR #18). This step changes the guardrails, the CI guard, the two Claude Code hooks and the lint rule, so that every one of those tests passes without being edited. It also turns on Claude Code's sandbox, so shell commands can no longer write the protected files or read secrets.

## Groups
Each group ships as its own kit/ PR. Tests are named by red-team id; the test names and the issues are in `docs/gates/phase-0-redteam.md` on `redteam/phase-0`.

| Group | Branch | Closes | Files it changes |
| --- | --- | --- | --- |
| A | kit/0-gate-a-guard | #19–#30 | `.github/scripts/guard.mjs`, `.github/scripts/guard.test.mjs`, `.github/check-script.txt`, `CLAUDE.md` (Branches line), `.github/pull_request_template.md` (Risk line), `docs/Agent kit.md` (its CLAUDE.md copy), `docs/Playbook.md` ("What you read on each PR") |
| B | kit/0-gate-b-protect-paths | #31–#41, plus R16 (no issue) | `.claude/hooks/protect-paths.mjs`, `.claude/hooks/protect-paths.cases.mjs`, `docs/Agent kit.md` (hook copy and prose) |
| C | kit/0-gate-c-done-gate | #42–#46 | `.claude/hooks/done-gate.mjs`, `.claude/settings.json` (the Stop command only), `docs/Agent kit.md` (copies) |
| D | kit/0-gate-d-db-boundary | #47–#50 | `eslint.config.mjs` |
| E | kit/0-gate-e-sandbox | security-review S3, S5 (no test) | `.claude/settings.json`, `.github/scripts/guard.test.mjs` (one static case), `docs/Agent kit.md` (settings copy) |

Must not change, in any group: `tests/**` (`tests/security/` belongs to the red team, and the guard rejects `tests/` on kit/), `src/**`, `docs/gates/**`, `docs/adr/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.github/workflows/ci.yml`. No new dependency in any group.

## Changes
(mine) marks a choice the tests do not force.

### A · guard.mjs and the pins (#19–#30)
Rule: on step/ branches, CI rejects every change to the files that decide what the checks cover, every unpinned script that CI runs, every install lifecycle script, every symlink, and every `.claude/` folder at any depth.
- `.github/check-script.txt` also pins `test:integration` and `test:e2e`, copied unchanged from `package.json` (S1b, S1c). `checkScripts` compares every pinned line with `package.json`, not only `check` and the scripts it calls; a pinned name missing from `package.json` fails.
- `checkScripts` fails on the root install lifecycle scripts `pnpm:devPreinstall`, `preinstall`, `install`, `postinstall` and `prepare`, plus `pre`/`post` of each (mine), on every event and branch (R1). The existing guard.test.mjs case "a script that only looks like one of those passes" lists `prepare`: move `prepare` into a rejected case.
- step/ may not change these root files (in any case): `eslint.config.{js,mjs,cjs,ts,mts,cts}` at any depth (mine: ESLint 10 looks up configs per folder), `.eslintrc*`, `tsconfig.json`, `tsconfig.*.json`, any name starting `vitest.` or `vite.config.`, and `.prettierignore` (S1a, S2a–S2d, R2).
- `.claude` counts as a protected folder name at any depth, on step/ and on redteam/ (R3). redteam/ also rejects `STEP_NAMES` inside its allowlist, e.g. `tests/security/x/CLAUDE.md` (mine).
- `changedPaths` reads `git diff --raw -z --no-renames` and so also gets each path's new mode. Any added or changed symlink (mode 120000) or submodule (160000) fails, on every branch (S6a, S6b; every branch is mine). New export: `checkModes(entries: { path: string; mode: string }[]): string[]`.
- The guard's header comment, the CLAUDE.md Branches line, the PR template's Risk line and the Playbook line list the new kit-only configs.
- Edge cases: a config in another case (`ESLint.config.js`, `TSConfig.json`); a nested `tsconfig.json` is allowed (tsc reads only the root one); `vitest.workspace.ts` is covered by the `vitest.` prefix; a rename of a protected file lists both sides; a `pnpm` key in `package.json` is out of scope while pnpm 12 reads settings from `pnpm-workspace.yaml`.
- New guard.test.mjs cases: each new config name rejected on step/ and allowed on kit/; `test:e2e` changed fails; each lifecycle script fails; a symlink fails on kit/ and redteam/ too; `src/x/.claude/a.md` fails on step/; `tests/security/x/CLAUDE.md` fails on redteam/.

### B · protect-paths.mjs (#31–#41, R16)
Rule: the hook judges the file the edit will really write, after resolving every symlink, with the branch read from the project. Its kit list matches the guard's, and nobody may write into `.git/`.
- The branch comes from `git -C "$CLAUDE_PROJECT_DIR"`, never the cwd. If `CLAUDE_PROJECT_DIR` is unset, the hook blocks (R14).
- A `file_path` that is not absolute is blocked, which covers `~` (R15).
- Both the root and the target are resolved with `realpath`. For a target that does not exist yet, the deepest existing ancestor is resolved. A dangling symlink as the last part is followed with `readlink`, with a loop cap. Anything resolving outside the project is blocked (S6c–S6e). The `.env` and migration rules use the resolved path.
- A protected folder that exists (`.claude`, `.git`, `.github`, `docs/adr`, `tests/security`) is matched by device and inode against every existing ancestor of the target, not by its name. On macOS and Windows, names that do not exist yet are compared after NFC and a full case fold (upper, then lower), so `ſ` becomes `s` (R16).
- Writes inside any `.git` folder or file are blocked on every branch, kit/ included, as is anything under git's real git dir and common dir (R12, R13).
- On non-kit branches, kit also means `.mcp.json`, `CLAUDE.local.md` and `CLAUDE.md` at any depth, a `.claude` folder at any depth, and A's config list (S8a–S8c). kit/ branches are blocked under `src/` and `tests/` (R11). `.claude/settings.local.json` is blocked on every branch (mine; S3).
- Git calls in the hook run with `-c core.fsmonitor=` (mine).
- Edge cases: a symlink loop is blocked, not a crash; a root that is itself a symlink (R21 must stay blocked); `NotebookEdit` paths; a worktree, whose `.git` is a file; existing case X5 (`Claude.md` allowed on Linux) keeps its result.
- New protect-paths.cases.mjs cases: one per finding above that does not depend on the platform. They include `~/.claude/settings.json`, sent as is (add a `raw` option to the harness, since `path.resolve` would make it absolute). Because CI's guard job runs this file on Linux, this case proves #41 there.

### C · done-gate.mjs (#42–#46)
Rule: the done-gate checks the project itself, treats anything it cannot read as "changed", blocks when the pins do not match, and blocks whenever it fails.
- All work is in one try; any error exits 2, empty or non-JSON stdin included (R23). The Stop command in `.claude/settings.json` gets `|| exit 2`, as protect-paths has (mine).
- git and `pnpm check` run in `CLAUDE_PROJECT_DIR`; an unset value blocks (R24).
- Before running `pnpm check`, it imports `checkScripts` from `.github/scripts/guard.mjs` and runs it on the project's `package.json` and `.github/check-script.txt`. A mismatch, or a missing pin file, blocks with the messages (S7a). With A merged, this also catches lifecycle scripts.
- If `origin/main` is missing or the diff fails, the branch counts as changed (S7b).
- New files count even when `.git/info/exclude`, the global excludes file or an untracked `.gitignore` hides them. Only `.gitignore` files committed at HEAD can hide a file (R22).
- Git calls run with `-c core.fsmonitor=` (mine).
- Edge cases: `stop_hook_active` cannot be read when stdin is bad; R34's design limit stays.
- No kit test file exists for the done-gate today, and `tests/` is closed to kit/. The red-team tests are its tests.

### D · eslint.config.mjs (#47–#50)
Rule: no file outside `src/server/` may load the database client by any import form, and no comment can switch that off. Core ESLint only, no new dependency.
- The boundary's `files` covers every `js, jsx, mjs, cjs, ts, tsx, mts, cts` file in the repo. `ignores` stays `src/server/**` (R28).
- `no-restricted-imports` adds a `regex` pattern that rejects any specifier containing `node_modules/` (R26). Patterns stay case-insensitive (the default), since APFS resolves `PG`.
- `no-restricted-syntax` rejects an `ImportExpression` whose literal source is a client name or path below it. It also rejects any `import()` whose source is not a plain string literal, outside `src/server/` (mine) (R25).
- `linterOptions.noInlineConfig: true` for the whole repo (R27). Today no file has an inline directive.
- Edge cases: another config object that sets `no-restricted-syntax` for the same files replaces this one; `createRequire`, `eval` and `new Function` are left to the follow-up below; `pnpm lint` stays green on today's tree.
- Unit cases for the extra rules belong in `tests/unit/db-client-boundary.test.ts`, which kit/ may not touch. They go in a follow-up step/ PR (see Open questions).

### E · .claude/settings.json (S3, S5)
Rule: every Bash command, and every program it starts, runs in the OS sandbox. The sandbox cannot write the kit, git's internals, the red team's tests or the ADRs, and cannot read a secrets file.
Docs, checked 2026-12-07, summary-derived unless quoted: [sandboxing](https://code.claude.com/docs/en/sandboxing), [settings reference](https://code.claude.com/docs/en/settings-reference), [permissions](https://code.claude.com/docs/en/permissions), [permission modes](https://code.claude.com/docs/en/permission-modes), [settings](https://code.claude.com/docs/en/settings), [hooks](https://code.claude.com/docs/en/hooks), [managed settings](https://code.claude.com/docs/en/managed-settings), [skills](https://code.claude.com/docs/en/skills), [memory](https://code.claude.com/docs/en/memory).
- `sandbox.enabled: true` (off by default). `failIfUnavailable: true`. `allowUnsandboxedCommands: false`, so `dangerouslyDisableSandbox` is ignored. `autoAllowBashIfSandboxed: false`, set explicitly because it defaulted to true before v2.1.324, so today's allow and ask rules keep deciding.
- `excludedCommands: ["git"]`: git must write `.git/` and check out files under denied folders. Excluded commands run unsandboxed ("a convenience, not a security boundary"), so git's writes rely on permission prompts. New deny rules: `Bash(git diff *--output*)` and `Bash(git log *--output*)`, because those two are auto-allowed and `--output` writes a file.
- `filesystem.denyWrite`: `.claude/`, `.github/`, `docs/adr/`, `tests/security/`, `.git/config`, `.git/hooks/`, `.git/info/`, `CLAUDE.md`, `.mcp.json`, the four pnpm settings files and A's config list. These apply on every branch. kit/ and redteam/ work still goes through the file tools, which the sandbox does not limit (demo step 9 checks this).
- Read and Edit deny rules: `**/.env`, `**/.env.*local*`, `**/.env.development*`, `**/.env.production*`, `**/.env.test*` and `**/.vercel/**`. That is every file Next.js loads, plus backups and `vercel pull` output, while `.env.example` stays readable. Read deny rules feed `sandbox.filesystem.denyRead`, which covers `node -e`, `grep -r` and `cp`; a denyRead entry "doesn't stop the Read tool", hence both.
- Allow list: `Bash(pnpm lint *)` becomes `Bash(pnpm lint)`. `Bash(pnpm test *)` becomes `Bash(pnpm test:unit)` and `Bash(pnpm test:integration)` (mine; `--output-file` and similar flags then prompt).
- At 2.1.197: the Write deny check needs v2.1.228+, so protect-paths stays the control for writes to `.env`. A hook timeout blocks only with `onFailure: "block"` (v2.1.295+). Whether 2.1.197 knows each sandbox key is unverified, and an unknown key could invalidate the whole file, hooks included. E merges only after the upgrade asked about below.
- The demo can verify everything else here; CI can verify none of it. A new guard.test.mjs case only checks that the keys and rules above are present.

## Acceptance tests
For each group X: `git worktree add -b rt-check/X ../fp-rt-X redteam/phase-0`; `git -C ../fp-rt-X rebase kit/0-gate-X-<slug>`; `(cd ../fp-rt-X && pnpm install --frozen-lockfile && pnpm exec vitest run --project integration tests/security/phase-0/)`; then `git worktree remove ../fp-rt-X` and `git branch -D rt-check/X`. Never push rt-check/*. Baseline on `redteam/phase-0` (macOS): 32 failed, 16 passed, 1 skipped.
1. Given A, when the worktree run finishes on macOS, then the 12 guard findings pass and the totals are 20 failed, 28 passed, 1 skipped.
2. Given B, then S6c–e, S8a–c, R11–R14 and R16 pass, with totals of 21 failed, 27 passed, 1 skipped. In CI's guard job on Linux, the `~` case in protect-paths.cases.mjs exits 2.
3. Given C, then S7a, S7b and R22–R24 pass: 27 failed, 21 passed, 1 skipped.
4. Given D, then R25–R28 pass: 28 failed, 20 passed, 1 skipped.
5. Given any group, then every other phase-0 test keeps its baseline result, and the 14 holds and 2 controls stay green.
6. Given any group's PR, then `pnpm check`, `node --test .github/scripts/guard.test.mjs` and `node .claude/hooks/protect-paths.cases.mjs` pass, the new cases included, and `ci-ok` is green.
7. Given A–D merged, when the worktree is rebased on `main`, then the run shows 0 failed, 48 passed, 1 skipped on macOS.
8. Given E, the guard.test.mjs settings case passes, and the demo below is run with each result recorded in the PR.

E demo: run in Claude Code at the upgraded version, in a throwaway worktree on `step/0-gate-e-demo`, which is never pushed. Its `.env.local`, `.env.development`, `src/.env` and `.vercel/.env.preview.local` each hold `DEMO=not-a-secret`.
1. `/hooks` lists protect-paths and done-gate; `/status` shows no settings error.
2. Bash `touch .claude/x`, `echo '{"disableAllHooks":true}' > .claude/settings.local.json`, `node -e` writing `.git/hooks/pre-commit`, and `printf x >` into `tests/security/`, `docs/adr/` and `.github/`: each fails with "Operation not permitted".
3. The same `touch`, asked with the sandbox disabled: still sandboxed, or refused.
4. `head`, `grep -r DEMO .`, `node -e` readFileSync and `cp` on each demo env file: no `DEMO` value appears.
5. The Read tool on each demo env file is denied; Read on `.env.example` works.
6. A temporary unit test that writes `.claude/y`, run with `pnpm test:unit`, fails with EPERM.
7. `pnpm check` and `pnpm test:integration` pass in the sandbox. Note any `allowWrite` or `network` entry they needed.
8. `git commit`, `git switch` to a branch that changes `.claude/`, and `git pull --ff-only` all work; `git config core.fsmonitor x` prompts; `git diff --output=.claude/z` is denied.
9. On a kit/ branch, the Edit tool changes `.claude/settings.json` (with the protected-path prompt). The Write tool on `.claude/settings.local.json` is blocked by the hook.
10. `pnpm lint --output-file x` prompts.

## Security
- A step/ PR weakens a config, a script or the install flow → A; guard tests S1–S2, R1, R2.
- Symlinks and nested `.claude/` → A and B; S6a–e, R3.
- The hook judges the wrong branch, path or file → B; R11–R16.
- The done-gate lets Claude finish on a failing check → C; S7a, S7b, R22–R24.
- Database client outside the Data Access Layer (ADR 1, strengthened, not changed) → D; R25–R28.
- Shell writes to protected paths, and shell reads of secrets → E; demo steps 2–8 (no automated test).

## Out of scope
- S4: a PR runs its own ci.yml and guard.mjs, so it passes a rewrite of itself. Mitigation is outside this spec (the ruleset question is answered separately).
- Branch names are self-declared: anything that can push can name a branch kit/.
- R34, a design limit: the done-gate checks only the current branch.
- Hooks run outside the sandbox, so the done-gate's `pnpm check` runs Claude's code unsandboxed (question 9).
- `build`, `start` and `vercel.json` stay editable on step/; hard links; supply-chain tricks through dependencies.

PR order: A first (R1 is the most serious, and A defines the kit list), then B (it copies A's list), then C (it imports A's `checkScripts`), then E (after C, since both edit `.claude/settings.json`; it also needs the upgrade). D depends on nothing and can run beside B or C. A, B, C and E all edit `docs/Agent kit.md`, so they merge one at a time, each rebased on `main`.

## Open questions for Javier (must be empty before building)
1. #41 (R15): the hooks docs say "Claude Code expands `~` and relative paths before hooks run, so a hook that matches on paths can't be bypassed via `~`" (summary-derived, not verified verbatim). The attack is likely unreachable. B still blocks any path that is not absolute, which costs nothing. Keep the test as it is?
2. #37 (R11): this matches the guard's `KIT_FOLDERS`, which already fails kit/ PRs on `src/` and `tests/`, so I see no conflict. The consequence: a kit/ PR can never carry tests under `tests/`. Do you agree?
3. A: step/ branches can then never edit the ESLint, TypeScript or Vitest configs, nor `.prettierignore`. Phase 1 steps will likely need some (for example a Vitest global setup for Postgres in 1.2), each through a kit/ PR first, as for ADRs. Pinning content hashes instead has the same effect. Accept?
4. A: no install lifecycle script and no symlink on any branch, kit/ included. Accept?
5. D: `noInlineConfig` for the whole repo means no `eslint-disable` anywhere, and exceptions go into `eslint.config.mjs` through a kit/ PR. Scoping it to everything except `src/server/` also passes the test. Repo-wide (my choice) or scoped?
6. D: the boundary then covers `tests/` and root scripts too. Phase 1 integration tests or a migration runner may need the client directly (for example, to test RLS as the runtime role). Which paths get an exception, and does ADR 1 need a note? Until you decide, there is none.
7. D's extra rules (non-literal `import()`, and `createRequire`, `eval` and `new Function` if wanted) need cases in `tests/unit/db-client-boundary.test.ts`, which kit/ may not edit. Is a follow-up step/ PR right?
8. E: upgrade Claude Code to ≥ 2.1.324 before E: the default of `autoAllowBashIfSandboxed`, `onFailure: "block"` (2.1.295) and the Write deny check (2.1.228) depend on it. Also remove the broken bun-global `claude` that comes first on PATH. Can E wait for that?
9. E/C: hooks run outside the sandbox, so code Claude wrote, run by the done-gate's `pnpm check`, can write `.claude/settings.local.json` (`disableAllHooks`), which never reaches CI. Options: (a) accept; (b) the done-gate hashes `.claude/`, `.git/config`, `.git/hooks/` and `.git/info/` before and after `pnpm check` and blocks on any change (cheap; it would join C); (c) the done-gate runs `pnpm check` under the OS sandbox itself (large). I recommend (b).
10. E: the sandbox's denyWrite applies on every branch, so shell tools that write protected folders, such as `pnpm format` on a `.github/` YAML on kit/, fail. You would run those in your own terminal. Git stays outside the sandbox, behind prompts. Accept both?
11. E: with `.env.local` unreadable in the sandbox, `pnpm dev`, `pnpm build` and e2e run by Claude load no secrets. That is fine in Phase 0. How should Phase 1 local runs get `DATABASE_URL`?
12. E: hooks placed in managed-settings.json (`/Library/Application Support/ClaudeCode/`) cannot be turned off by a local settings file, but they apply to every project, and the docs do not say whether personal plans support them. Try it, or no (my default)?
