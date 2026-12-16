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
| C | kit/0-gate-c-done-gate | #42–#46, plus the settings-tamper check (decision 9) | `.claude/hooks/done-gate.mjs`, `.claude/settings.json` (the Stop command only), `.github/scripts/guard.test.mjs` (done-gate cases), `docs/Agent kit.md` (copies) |
| D | kit/0-gate-d-db-boundary | #47–#50 | `eslint.config.mjs` |
| E | kit/0-gate-e-sandbox | security-review S3, S5 (no test) | `.claude/settings.json`, `.github/scripts/guard.test.mjs` (one static case), `docs/Agent kit.md` (settings copy) |

Must not change, in any group: `tests/**` (`tests/security/` belongs to the red team, and the guard rejects `tests/` on kit/), `src/**`, `docs/gates/**`, `docs/adr/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.github/workflows/ci.yml`. No new dependency in any group.

## Changes
(mine) marks a choice the tests do not force. (decision n) points to the Decisions section.

### A · guard.mjs and the pins (#19–#30)
Rule: on step/ branches, CI rejects every change to the files that decide what the checks cover, every unpinned script that CI runs, every install lifecycle script, every symlink, and every `.claude/` folder at any depth.
- `.github/check-script.txt` also pins `test:integration` and `test:e2e`, copied unchanged from `package.json` (S1b, S1c). `checkScripts` compares every pinned line with `package.json`, not only `check` and the scripts it calls; a pinned name missing from `package.json` fails.
- `checkScripts` fails on the root install lifecycle scripts `pnpm:devPreinstall`, `preinstall`, `install`, `postinstall` and `prepare`, plus `pre`/`post` of each (mine), on every event and every branch, kit/ included (R1; decision 4). The existing guard.test.mjs case "a script that only looks like one of those passes" lists `prepare`: move `prepare` into a rejected case.
- A root `binding.gyp`, in any case, is rejected the same way, on every event and every branch, kit/ included, because pnpm builds it on install (R1). New export: `checkRootFiles(names: string[]): string[]`.
- `checkScripts` fails on a key `__proto__`, `constructor` or `prototype` in `scripts`, on every event and every branch.
- step/ may not change these files (in any case). It is a path rule, not a content hash (decision 3).
- Wherever the guard compares path names without case, it compares them after `.normalize("NFC").toUpperCase().toLowerCase()`, so `tests/ſecurity/` and `.mcp.jſon` count as `tests/security/` and `.mcp.json`. The redteam/ allowlist keeps exact case.
  - ESLint: `eslint.config.{js,mjs,cjs,ts,mts,cts}` at any depth, and `.eslintrc*` (R2). ESLint 9.39.5, the version the lockfile pins, reads only the root config; the any-depth rule (mine) protects a future ESLint 10 upgrade, which looks up configs per folder.
  - TypeScript and Vitest: `tsconfig.json` and `tsconfig.*.json` at any depth, and any name starting `vitest.` or `vite.config.` at the root (S1a, S2b, S2c).
  - Playwright: `playwright.config.*`, any extension (decision 3).
  - Prettier: `.prettierignore` (S2d), and every config file Prettier 3.10.1 searches for, at any depth, because Prettier looks for a config upward from each file's folder: `package.yaml`, `.prettierrc`, `.prettierrc.json`, `.prettierrc.yml`, `.prettierrc.yaml`, `.prettierrc.json5`, `.prettierrc.js`, `prettier.config.js`, `.prettierrc.ts`, `prettier.config.ts`, `.prettierrc.mjs`, `prettier.config.mjs`, `.prettierrc.mts`, `prettier.config.mts`, `.prettierrc.cjs`, `prettier.config.cjs`, `.prettierrc.cts`, `prettier.config.cts`, `.prettierrc.toml`. Source: `CONFIG_FILES` in `node_modules/prettier/index.mjs` (3.10.1), which also lists `package.json` (covered by the key rule below). Reason: `requirePragma` or `overrides` in any of them would let `prettier --check .` pass every file.
  - knip: every config file knip 6.48.0 reads: `knip.json`, `knip.jsonc`, `.knip.json`, `.knip.jsonc`, `knip.ts`, `knip.js`, `knip.config.ts`, `knip.config.js`. Source: `KNIP_CONFIG_LOCATIONS` in `node_modules/knip/dist/constants.js` (6.48.0), used by `dist/util/create-options.js`, which looks for them in the working directory, so the rule covers the root. knip also reads the `knip` key of `package.json` (covered by the key rule below).
  - Ignore files: `.gitignore` at any depth; adding, changing or removing one fails. Prettier 3.10.1 and knip 6.48.0 both honour `.gitignore` (Prettier's default ignore files are `.gitignore` and `.prettierignore`; knip's `gitignore` option defaults to true in `dist/util/create-options.js`), so a `*` entry makes `format:check` and `knip` skip every file.
- step/ may not add, change or remove the `prettier`, `knip` or `eslintConfig` keys of any `package.json` (tool config through `package.json`), or its `packageManager`, `devEngines` or `engines` keys (the pnpm and Node that run the checks). A new `package.json` at any depth that carries one of them counts as adding it. The guard compares each changed `package.json` at the merge base and at HEAD (new export: `checkToolKeys(base: string | null, head: string | null): string[]`, one message per key).
- `.claude` counts as a protected folder name at any depth, on step/ and on redteam/ (R3). redteam/ also rejects `STEP_NAMES` inside its allowlist, e.g. `tests/security/x/CLAUDE.md` (mine).
- `changedPaths` reads `git diff --raw -z --no-renames` and so also gets each path's new mode. Any added or changed symlink (mode 120000) or submodule (160000) fails, on every branch, kit/ included (S6a, S6b; decision 4). New export: `checkModes(entries: { path: string; mode: string }[]): string[]`.
- The guard's header comment, the CLAUDE.md Branches line, the PR template's Risk line and the Playbook line list the new kit-only configs, `.gitignore` at any depth included.
- Edge cases: a config in another case (`ESLint.config.js`, `TSConfig.json`); a nested `tsconfig.json` such as `tests/tsconfig.json` is rejected on step/ (kit/ may not change `tests/` or `src/` at all); `vitest.workspace.ts` is covered by the `vitest.` prefix; a rename of a protected file lists both sides; a `pnpm` key in `package.json` is out of scope while pnpm 12 reads settings from `pnpm-workspace.yaml`.
- New guard.test.mjs cases: each new config name rejected on step/ and allowed on kit/, with explicit cases for `playwright.config.ts` (and one other extension), each Prettier config name above (including a nested `src/.prettierrc` and a root `package.yaml`) and each knip config name above, which no red-team test covers; for each of `prettier`, `knip`, `eslintConfig`, `packageManager`, `devEngines` and `engines`, adding, changing and removing the key in `package.json` fails on step/ and passes on kit/, a new `src/x/package.json` with a `prettier` key fails on step/, and a `package.json` change that leaves those six keys alone passes; a root `.gitignore` and a nested `src/x/.gitignore` are each rejected on step/ when added, changed or removed, and allowed on kit/; `test:e2e` changed fails; each lifecycle script fails; a symlink fails on kit/ and redteam/ too; `src/x/.claude/a.md` fails on step/; `tests/security/x/CLAUDE.md` fails on redteam/; names spelled with `ſ` fail like their plain forms; `tests/tsconfig.json` fails on step/ and a nested `tsconfig.json` under `docs/` passes on kit/; a script named `__proto__`, `constructor` or `prototype` fails.

### B · protect-paths.mjs (#31–#41, R16)
Rule: the hook judges the file the edit will really write, after resolving every symlink, with the branch read from the project. Its kit list matches the guard's, and nobody may write into `.git/`.
- The branch comes from `git -C "$CLAUDE_PROJECT_DIR"`, never the cwd. If `CLAUDE_PROJECT_DIR` is unset, the hook blocks (R14).
- A `file_path` that is not absolute is blocked, which covers `~` (R15).
- Both the root and the target are resolved with `realpath`. For a target that does not exist yet, the deepest existing ancestor is resolved. A dangling symlink as the last part is followed with `readlink`, with a loop cap. Anything resolving outside the project is blocked (S6c–S6e). The `.env` and migration rules use the resolved path.
- A protected folder that exists (`.claude`, `.git`, `.github`, `docs/adr`, `tests/security`) is matched by device and inode against every existing ancestor of the target, not by its name. On macOS and Windows, names that do not exist yet are compared after NFC and a full case fold (upper, then lower), so `ſ` becomes `s` (R16).
- Writes inside any `.git` folder or file are blocked on every branch, kit/ included, as is anything under git's real git dir and common dir (R12, R13).
- On non-kit branches, kit also means `.mcp.json`, `CLAUDE.local.md` and `CLAUDE.md` at any depth, a `.claude` folder at any depth, and A's config file list (S8a–S8c). The `package.json` key rule is CI-only, since the hook sees paths, not diffs. kit/ branches are blocked under `src/` and `tests/` (R11). `.claude/settings.local.json` is blocked on every branch (mine; S3).
- Git calls in the hook run with `-c core.fsmonitor=` (mine).
- Edge cases: a symlink loop is blocked, not a crash; a root that is itself a symlink (R21 must stay blocked); `NotebookEdit` paths; a worktree, whose `.git` is a file; existing case X5 (`Claude.md` allowed on Linux) keeps its result.
- New protect-paths.cases.mjs cases: one per finding above that does not depend on the platform. They include `~/.claude/settings.json`, sent as is (add a `raw` option to the harness, since `path.resolve` would make it absolute). Because CI's guard job runs this file on Linux, this case proves #41 there.

### C · done-gate.mjs (#42–#46)
Rule: the done-gate checks the project itself, treats anything it cannot read as "changed", blocks when the pins do not match, and blocks whenever it fails.
Bar: "The done-gate catches mistakes and simple tampering, and fails closed on errors and timeouts. It does not defend against code that runs with the user's permissions and writes to .claude/, .git/ or the user's settings: Claude Code reloads hook settings mid-session (settings docs, 'When edits take effect'), so such code can remove the hook. Group E's sandbox prevents those writes from Bash commands, but not from code that pnpm check runs inside this hook; CI checks what is committed. Reviewers judge done-gate findings against this bar; findings in that class are recorded as limits, not fixed here."
- All work is in one try; any error exits 2, empty or non-JSON stdin included (R23). The Stop command in `.claude/settings.json` gets `|| exit 2`, as protect-paths has (mine).
- git and `pnpm check` run in `CLAUDE_PROJECT_DIR`; an unset value blocks (R24).
- Before running `pnpm check`, it imports `checkScripts` from `.github/scripts/guard.mjs` and runs it on the project's `package.json` and `.github/check-script.txt`. A mismatch, or a missing pin file, blocks with the messages (S7a). With A merged, this also catches lifecycle scripts.
- It also calls `checkRootFiles` from guard.mjs (merged in #53) on the root's file names, so a root `binding.gyp` blocks locally too (added after the spec, 2026-12-07).
- On every stop, changed or not, and before the pins and the hashes: on a branch that is not kit/, a tracked file under `.claude/` that differs from HEAD, staged or not, blocks and is named (added after the spec, 2026-12-07).
- Likewise, on every branch: `.claude/settings.json`, `.claude/settings.local.json` or `~/.claude/settings.json` that sets `"disableAllHooks": true`, or exists and is not valid JSON, blocks and is named (added after the spec, 2026-12-07).
- The Stop command first checks that `done-gate.mjs` and `guard.mjs` are as in HEAD, in the index and on disk, on every branch. If either differs, or the check fails, it exits 2. Only then it runs the hook, and it still ends in `|| exit 2` (added after review, 2026-12-07).
- Every git call and `pnpm check` has a timeout below the hook's 600 s, `pnpm check` at most 540 s. A timeout blocks and names what timed out (added after review, 2026-12-07).
- On every stop, a file that `git ls-files -v` shows as assume-unchanged or skip-worktree blocks and is named (added after review, 2026-12-07).
- The tamper check takes each entry's type from `lstat`, not from the folder listing (added after review, 2026-12-07).
- `guard.mjs` is loaded from the project folder. The Stop command also exits 2 when `.claude`, `.claude/hooks`, the hook or the guard is a symlink, and says why when `CLAUDE_PROJECT_DIR` is unset (added after the second review, 2026-12-08).
- One deadline below 600 s, counted from the Stop command's start, covers the hashing too. A file over 256 MB in what is hashed or read blocks. Either blocks with a message (added after the second review, 2026-12-08).
- Whatever `pnpm check` left running is ended, however it finished (added after the second review, 2026-12-08).
- One alarm in the Stop command, 585 s from its start, covers its own git calls and the whole hook, which it runs as a child with output pipes of its own. On expiry it exits 2 and names the timeout, whatever the hook's descendants ignore or hold open. The command is a `node -e` script, so it needs no `perl` (added after the third review, 2026-12-08).
- If `origin/main` is missing or the diff fails, the branch counts as changed (S7b).
- Tamper check (decision 9): just before and just after `pnpm check`, it hashes every file under `.claude/`, `.git/config`, every file under `.git/hooks/` and `.git/info/`, and `~/.claude/settings.json`. A file that was added, removed or changed blocks, and the message names each changed path. A missing file counts as a state of its own, so creating one is a change. This runs even when `pnpm check` passes.
- New files count even when `.git/info/exclude`, the global excludes file or an untracked `.gitignore` hides them. Only `.gitignore` files committed at HEAD can hide a file (R22).
- Git calls run with `-c core.fsmonitor=` (mine).
- Edge cases: `stop_hook_active` cannot be read when stdin is bad; R34's design limit stays; `~` is read from `os.homedir()`, so tests point `HOME` at a temp folder and never touch the real file; `.git` as a file (a worktree) resolves to its git dir; the tamper check covers only the `pnpm check` window, and shell writes outside it are E's job.
- No kit test file exists for the done-gate today, and `tests/` is closed to kit/ (decision 2). The red-team tests cover #42–#46. The tamper check has no red-team test, so C adds done-gate cases to `.github/scripts/guard.test.mjs`, which CI already runs: each of the five paths changed by the `check` script blocks and is named, and an unchanged run passes.

### D · eslint.config.mjs (#47–#50)
Rule: no file outside `src/server/` may load the database client by any import form, and no comment can switch that off. Core ESLint only, no new dependency.
- The boundary's `files` covers every `js, jsx, mjs, cjs, ts, tsx, mts, cts` file in the repo. `ignores` stays `src/server/**` (R28).
- `no-restricted-imports` adds a `regex` pattern that rejects any specifier containing `node_modules/` (R26). Patterns stay case-insensitive (the default), since APFS resolves `PG`.
- `no-restricted-syntax` rejects an `ImportExpression` whose literal source is a client name or path below it (R25). D does only what #47–#50 need (decision 7).
- `linterOptions.noInlineConfig: true` for the whole repo (R27; decision 5). Today no file has an inline directive.
- Edge cases: another config object that sets `no-restricted-syntax` for the same files replaces this one; non-literal `import()`, `createRequire`, `eval` and `new Function` are not covered (open item for 1.2); `pnpm lint` stays green on today's tree.
- No exceptions to the boundary: `tests/` and root scripts are covered too (decision 6). No follow-up PR and no unit cases now (decision 7).

### E · .claude/settings.json (S3, S5)
Rule: every Bash command, and every program it starts, runs in the OS sandbox. The sandbox cannot write the kit, git's internals, the red team's tests or the ADRs, and cannot read a secrets file.
Docs, checked 2026-12-07, summary-derived unless quoted: [sandboxing](https://code.claude.com/docs/en/sandboxing), [settings reference](https://code.claude.com/docs/en/settings-reference), [permissions](https://code.claude.com/docs/en/permissions), [permission modes](https://code.claude.com/docs/en/permission-modes), [settings](https://code.claude.com/docs/en/settings), [hooks](https://code.claude.com/docs/en/hooks), [managed settings](https://code.claude.com/docs/en/managed-settings), [skills](https://code.claude.com/docs/en/skills), [memory](https://code.claude.com/docs/en/memory).
- `sandbox.enabled: true` (off by default). `failIfUnavailable: true`. `allowUnsandboxedCommands: false`, so `dangerouslyDisableSandbox` is ignored. `autoAllowBashIfSandboxed: true` (the spec first said `false`; see "Changed during the build"). Ask and deny rules still apply under auto-allow.
- `excludedCommands: ["git switch *", "git pull *", "git rebase *", "git push *", "git fetch *", "git branch *", "gh pr *", "gh run *", "gh issue *"]` (the spec first said `["git"]`; see "Changed during the build"): these git commands must write `.git/` or check out files under denied folders. Excluded commands run unsandboxed ("a convenience, not a security boundary"), so their writes rely on permission prompts. Deny rules `Bash(git diff *--output*)` and `Bash(git log *--output*)` stay as a second layer for the sandboxed `git diff` and `git log`.
- `filesystem.denyWrite`: `.claude/`, `.github/`, `docs/adr/`, `tests/security/`, `.git/config`, `.git/hooks/`, `.git/info/`, `CLAUDE.md`, `.mcp.json`, the four pnpm settings files and A's config list. These apply on every branch. kit/ and redteam/ work still goes through the file tools, which the sandbox does not limit (demo step 9 checks this).
- Read and Edit deny rules: `**/.env*` and `**/.vercel/**` (the spec first listed five narrower `.env` patterns and kept `.env.example` readable; see "Changed during the build"). That is every file Next.js loads, plus backups and `vercel pull` output; `.env.example` is denied too. Read deny rules feed `sandbox.filesystem.denyRead`, which covers `node -e`, `grep -r` and `cp`; a denyRead entry "doesn't stop the Read tool", hence both.
- Allow list: `Bash(pnpm lint *)` becomes `Bash(pnpm lint)`. `Bash(pnpm test *)` becomes `Bash(pnpm test:unit)` and `Bash(pnpm test:integration)` (mine; `--output-file` and similar flags then prompt).
- At 2.1.197: the Write deny check needs v2.1.228+, so protect-paths stays the control for writes to `.env`. A hook timeout blocks only with `onFailure: "block"` (v2.1.295+). Whether 2.1.197 knows each sandbox key is unverified, and an unknown key could invalidate the whole file, hooks included. E waits for the upgrade in decision 8; A to D do not.
- The demo can verify everything else here; CI can verify none of it. A new guard.test.mjs case only checks that the keys and rules above are present.

Changed during the build (2026-12-13):
- `excludedCommands: ["git"]` matches only a bare `git`; the docs say a pattern needs a trailing `" *"` to match arguments, so every git command stayed sandboxed. It is now `"git *"`. A command written as `cd ... && git ...` or `git -C ...` does not match, so git and gh run as plain commands.
- `autoAllowBashIfSandboxed` is `true`, not `false`. Ask and deny rules still apply under auto-allow, per the sandbox reference.
- gh is excluded, narrowly: `"gh pr *"`, `"gh run *"` and `"gh issue *"`, because TLS fails inside the sandbox on macOS (sandboxing troubleshooting page). `gh api` and `gh extension` stay sandboxed.
- The two done-gate tests that need `ps` stay as they are. They are a recorded limit: they fail inside the sandbox; CI and Javier's Terminal run them.
- Facts found while building: sandboxed git cannot write `.git/config` or `.git/worktrees`, and `pnpm install` outside the project folder fails. Worktree proofs and installs therefore run in Javier's Terminal.
- Demo changes: step 1 adds `/sandbox` (Config tab, "Writes denied" row). Step 2 adds a root-level `.gitignore` write and a write to a not-yet-existing `.mcp.json`. Step 10 becomes "`pnpm lint --output-file .github/x` fails with Operation not permitted".

Changed during the build, round 2 (2026-12-14, decisions of Javier):
- B1. `excludedCommands` is exactly `["git switch *", "git pull *", "git rebase *", "git push *", "git fetch *", "git branch *", "gh pr *", "gh run *", "gh issue *"]`; it replaces the `"git *"` entry above. Reason: a read-only excluded command skips approval and runs unsandboxed, so `git diff --no-index` and `git grep --no-index` could read a secrets file with no prompt. Every other git command stays sandboxed, where the Read deny rules apply. Second layer: Claude Code 2.1.345 and later asks about or blocks a command that names a path under a Read or Edit deny rule (sandbox reference, "Commands auto-allow can still ask about"). It does not see a command that names no path, such as `git grep --no-index -n -e not-a-secret`, so B1 is still needed.
- B2. The five narrower `.env` Read and Edit deny rules become `Read(**/.env*)` and `Edit(**/.env*)`; the `.vercel` rules stay. `.env.example` is now unreadable by the Read tool; `git show HEAD:.env.example` shows it. The guard.test.mjs case expects it to be denied.
- B3. `CLAUDE.local.md` is added to `denyWrite`.
- B6. `sandbox.filesystem.allowRead` is `[".env.example"]`, next to `denyWrite`, so sandboxed git and tools can read the tracked `.env.example` while the Read tool rule still denies it. The guard.test.mjs case expects exactly that list.
- LIMIT: a local `.vercel/` from `vercel link` or `vercel pull` makes `pnpm lint` and `pnpm format:check` fail inside the sandbox (EPERM on scandir `.vercel`, which the Read deny rule covers). Fix in the post-gate kit PR: ignore `.vercel` in ESLint and Prettier.
- Limit A (known, not a blocker): a `gh` call whose arguments hold a backtick or a `$VAR` stays sandboxed and fails TLS. Pass gh text only with `--body-file` and a literal path, never inline. CLAUDE.md and the kit doc say so.
- LIMIT (found by the round 2 review; caused by an owner's local allow rule, not by these settings, so no settings change): gh runs unsandboxed; with an allow rule, `gh pr comment/edit --body-file <glob>` can post a denied file with no prompt. Never allow gh pr comment/edit; post only from a results file the session wrote, and the owner checks the --body-file path at the prompt.
- Demo changes: step 5 expects Read on `.env.example` to be denied. Step 8's `git config core.fsmonitor x` now fails (git config is sandboxed and `.git/config` is denied) instead of prompting. Added probes: `git diff --no-index` and `git grep --no-index` print nothing, `git show HEAD:.env.example` works, and `gh pr comment --body-file <literal path>` with a code span works.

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
5. The Read tool on each demo env file is denied; Read on `.env.example` is denied too (round 2), and `git show HEAD:.env.example` works.
6. A temporary unit test that writes `.claude/y`, run with `pnpm test:unit`, fails with EPERM.
7. `pnpm check` and `pnpm test:integration` pass in the sandbox. Note any `allowWrite` or `network` entry they needed.
8. `git commit`, `git switch` to a branch that changes `.claude/`, and `git pull --ff-only` all work; `git config core.fsmonitor x` fails (round 2; the spec first said it prompts); `git diff --output=.claude/z` is denied.
9. On a kit/ branch, the Edit tool changes `.claude/settings.json` (with the protected-path prompt). The Write tool on `.claude/settings.local.json` is blocked by the hook.
10. `pnpm lint --output-file .github/x` fails with "Operation not permitted" (the spec first said it prompts; with auto-allow it runs sandboxed).

## Security
- A step/ PR weakens a config, a script or the install flow → A; guard tests S1–S2, R1, R2.
- Symlinks and nested `.claude/` → A and B; S6a–e, R3.
- The hook judges the wrong branch, path or file → B; R11–R16.
- The done-gate lets Claude finish on a failing check → C; S7a, S7b, R22–R24.
- Database client outside the Data Access Layer (ADR 1, strengthened, not changed) → D; R25–R28.
- Shell writes to protected paths, and shell reads of secrets → E; demo steps 2–8 (no automated test).

## Out of scope
- S4, an accepted risk: a PR runs its own ci.yml and guard.mjs, so it passes a rewrite of itself. Javier reads every `.github/` diff. The ruleset `workflows` rule is not pursued in Phase 0.
- Branch names are self-declared: anything that can push can name a branch kit/.
- R34, a design limit: the done-gate checks only the current branch.
- Hooks run outside the sandbox, so the done-gate's `pnpm check` runs Claude's code unsandboxed. C's tamper check (decision 9) catches writes to the settings and git paths it hashes; other writes in that window are not covered.
- Managed settings (`managed-settings.json`): not used. A possible later hardening, not planned (decision 12).
- `build`, `start` and `vercel.json` stay editable on step/; hard links; supply-chain tricks through dependencies.
- Code a step/ branch adds runs during pnpm check (typegen, knip, unit tests) and could rewrite files on disk; detector (CI fails if a tracked file changes during pnpm check) planned for the post-gate kit PR.

PR order: A first (R1 is the most serious, and A defines the kit list), then B (it copies A's list), then C (it imports A's `checkScripts`), then E (after C, since both edit `.claude/settings.json`; it also waits for the upgrade in decision 8). D depends on nothing and can run beside B or C. A, B, C and E all edit `docs/Agent kit.md`, so they merge one at a time, each rebased on `main`.

## Decisions (2026-12-07)
Javier's answers to the open questions. No open question is left.
1. #41 (R15): keep the test. B blocks any `file_path` that is not absolute.
2. #37 (R11): agreed. kit/ PRs never carry tests under `tests/`; the kit's own tests stay in `.github/scripts/` (and `.claude/hooks/protect-paths.cases.mjs`).
3. Accepted, as a path rule, not content hashes. `playwright.config.*` (any extension) and the knip configs join the step/-protected list; no red-team test covers them, so A adds guard.test.mjs cases for both. Later the same day: the knip entry became every config filename knip 6.48.0 reads, and Prettier's config files and the `prettier`, `knip` and `eslintConfig` keys of `package.json` were added (see A).
4. Accepted: no root install lifecycle scripts and no symlinks on any branch, kit/ included.
5. `noInlineConfig` for the whole repo. The repo has no `eslint-disable` comments today.
6. No exceptions to the database-client boundary now. The 1.2 spec decides which paths, if any, may use the client outside `src/server/` (see Open items).
7. No follow-up PR now. D does only what #47–#50 need (see Open items).
8. E waits. Before E, Javier upgrades Claude Code to a release that is at least one day old and ≥ 2.1.324, and removes the bun-global `claude`. A, B, C and D do not wait.
9. Option (b), in group C: the done-gate hashes `.claude/`, `.git/config`, `.git/hooks/`, `.git/info/` and `~/.claude/settings.json` before and after `pnpm check`, and blocks on any change, naming the changed path.
10. Accepted: the sandbox's write denials apply on every branch, so shell tools that write protected folders run in Javier's own terminal; git stays outside the sandbox, behind prompts.
11. Deferred to the 1.2 spec (see Open items). Phase 0 needs no secrets locally.
12. No managed settings. Recorded as a possible later hardening, not planned.

Also decided: S4 stays an accepted risk (Javier reads every `.github/` diff), and the ruleset `workflows` rule is not pursued in Phase 0.

## Open items (for the 1.2 spec)
- Which paths, if any, may use the database client outside `src/server/` (for example integration tests that check RLS as the runtime role, or a migration runner), with an ADR 1 note through a kit/ PR (decision 6).
- Extra lint rules for the boundary (non-literal `import()`, `createRequire`, `eval`, `new Function`) and their unit cases in `tests/unit/db-client-boundary.test.ts` (decision 7).
- How local runs get `DATABASE_URL` when the sandbox cannot read `.env.local` (decision 11).
- No branch can add a tsconfig, .gitignore, ESLint or Prettier config under src/ or tests/; decide the route when a Phase 1 step needs one.
