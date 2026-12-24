# 0-post-gate · Post-gate kit PR
Phase 0 · Model Sonnet · Branch kit/0-post-gate · Issue #59

## Goal
This step clears the seven known security alerts in the project's developer tools, and moves the owner's working rules out of Claude Code's private memory into `CLAUDE.md`, where every session reads them. It also makes CI fail when `pnpm check` changes a file, and corrects the dates and the result in the Phase 0 records.

## Changes
TESTED marks what the tech lead ran on 2026-12-23 on a copy of 644321a (Node 26.13.1, pnpm 12.23.0). If one of these facts turns out wrong, stop and report. (mine) marks a choice the owner's brief does not make.
- Create: nothing.
- Change: the files named in A to D.
- Must not change: `src/`, `tests/`, `docs/adr/`, `.claude/hooks/`, `.claude/agents/`, `package.json`, and the Stop command in `.claude/settings.json`.

### A · Audit alerts: `pnpm-workspace.yaml`, `pnpm-lock.yaml`
- TESTED: `pnpm audit` shows 7 alerts (6 moderate, 1 low): minimatch 10.2.6 and qs 6.15.1 through Stryker, and minimatch 11.0.9 through typescript-eslint. Do not upgrade Stryker: 10.2.0 still asks for minimatch `~10.2.4` and typed-rest-client `~2.3.0`.
- TESTED fix: an `overrides:` block in `pnpm-workspace.yaml`, each line with a comment saying when to remove it:
  - `'@stryker-mutator/core>minimatch': ^11.0.10`, until Stryker itself asks for 11.0.10 or later.
  - `'@typescript-eslint/typescript-estree>minimatch': ^11.0.10`, until typescript-eslint does. Its `^11.0.1` already allows the fix; the override makes the lockfile move to it.
  - `'typed-rest-client>qs': ^6.16.1`, until typed-rest-client, which pins 6.15.1, asks for 6.16.1 or later.
- Order: edit `pnpm-workspace.yaml` before anything else. Then stop and give the owner one Terminal command, `pnpm install`, because the sandbox blocks installs.
- Trust `pnpm check` only after that install. Before it, pnpm 12's own install attempt fails in the sandbox with a warning, and the check runs on the old packages. The Stop hook runs outside the sandbox, so pnpm may already install when the build stops; test 1 judges the lockfile either way.
- Expected in `pnpm-lock.yaml`: an `overrides:` block; new versions of minimatch, qs, brace-expansion and `@isaacs/nonrecursive-glob-match`; and next's optional `@babel/core` peer moving from 8.0.10 to 7.29.13, which any re-resolve does. That move only relabels `next` and `styled-jsx`, since both Babel versions are already in the file. If any other package moves, stop and report.
- The PR body quotes the TESTED result: `pnpm audit` says "No known vulnerabilities found", `pnpm check` passes, and Stryker killed 5 of 5 mutants in a sample module. A kit/ branch may not add `src/` or `tests/` files to repeat it.

### B · Owner rules: `CLAUDE.md`, `.claude/settings.json`, `docs/Agent kit.md`, `.github/scripts/guard.test.mjs`
- `CLAUDE.md` gets a section `## Working with the owner`, after "Definition of done" (mine), with these rules:
  - Project state comes from docs/Playbook.md, git and GitHub.
  - Before a new branch: `git switch main`, `git pull --ff-only`, then branch. If it is not a fast-forward, stop and report.
  - After opening a PR, stop until the owner says it is merged. Never merge unless the owner asks for that merge.
  - While CI, a subagent or a push on an open PR is still running, start every message with "Don't merge yet" and name what is running. Say plainly when it is safe to merge.
  - Keep docs/Playbook.md status current, with evidence. Tick gate boxes only when the owner says so.
  - The sandbox blocks installs, downloads and worktrees: give the owner a Terminal command. Scratch files go in the session scratchpad. Search with `git grep`.
- Nothing else in `CLAUDE.md` changes. Its Commands line stays ahead of the script until 1.2 (0.5 spec).
- `.claude/settings.json` gets `"autoMemoryEnabled": false` at the top level, as the first key (mine), so the diff is one added line. Reason: protect-paths and the sandbox block every memory save, so memory can only go stale, and a save attempt can stop a build.
- `docs/Agent kit.md`: its copies of both files stay identical to the real ones.
- `guard.test.mjs`: one static case that fails if `autoMemoryEnabled` is not `false`.

### C · CI check: `.github/workflows/ci.yml`, `.github/scripts/guard.test.mjs`
This is the "detector" that docs/specs/0-gate-fixes.md promised.
- In the `check` job, a step right after `- run: pnpm check` prints `git status --porcelain` and fails if there is any output, or if git itself fails (mine). TESTED: there is none after a green `pnpm check`. The `pnpm check` line stays as it is, because two `breaks` cases edit it.
- `checkWorkflow` requires this step, line for line and in that place, so that `if:` or `continue-on-error:` cannot weaken it (mine). One new `breaks` case removes the step.
- Limit, stated in a comment on the step: it catches mistakes, not code that hides its changes from git.

### D · Records: `docs/Playbook.md`, `docs/gates/phase-0.md`
- Playbook: Phase 0's Finished date becomes Dec 21, 2026, and "Last updated" becomes the build date. The gate-report line becomes: "Passed Dec 21, 2026. The owner confirmed the GitHub items on Dec 18 and 20 and signed off the `.claude/` item on Dec 21."
- Gate report, Result: "PASS", followed by the same confirmations.
- Gate report, Dependabot line: add that this PR cleared the alerts. Name the PR by issue #59, since it has no number yet, and give `pnpm audit` as the evidence, since Dependabot rescans only after the merge (mine).
- Gate report, Sandbox risks, one new limit: switching to a branch based on `main` from before PR #57 loads the old settings, so the sandbox is off until you switch back or rebase.

## Acceptance tests
1. Given the owner has run `pnpm install`, when a `node -e` script compares the names and versions under `packages:` in `pnpm-lock.yaml` with `origin/main`, then only minimatch, qs, brace-expansion and `@isaacs/nonrecursive-glob-match` differ, and minimatch 10.2.6, minimatch 11.0.9 and qs 6.15.1 are gone. The first of the file's two YAML documents, for pnpm itself, does not change.
2. Given the PR, when CI's audit job runs, then its log says "No known vulnerabilities found" (on 644321a: "7 vulnerabilities found"). The job counts every severity, though it fails only on high.
3. Given the PR, when `gh pr checks <n>` runs, then every CI job passes, e2e and `ci-ok` included, and so does Vercel.
4. Given `guard.test.mjs`, when `autoMemoryEnabled` is missing or `true`, then the new case fails; when it is `false`, it passes. The PR shows both.
5. Given `CLAUDE.md`, when `git diff --numstat origin/main...HEAD -- CLAUDE.md` runs, then no line is deleted, so the Commands line is unchanged, and `git grep -c "^## Working with the owner" -- CLAUDE.md` counts 1.
6. Given `.claude/settings.json`, when the same numstat runs on it, then it shows 1 line added and 0 deleted, so the Stop command is unchanged.
7. Given `docs/Agent kit.md`, when a `node -e` comparison runs, then its copies of `CLAUDE.md` and `.claude/settings.json` match the files byte for byte.
8. Given `guard.test.mjs`, when it runs, then `checkWorkflow` finds no violation in `ci.yml` and rejects the copy without the new step.
9. Given a throwaway git repository outside this one, when the new step's script runs there, then it names the file and fails after a tracked file changes and after a new file appears, and passes on a clean tree. The PR shows the three results.
10. Given the records, when `git grep` runs, then `docs/Playbook.md` has no "Dec 20, 2026" left and has "Dec 21, 2026" in the Phase 0 row and the gate-report line; `docs/gates/phase-0.md` has no "pending owner confirmation" left, and has "cleared" in the Dependabot line and "loads the old settings" in the new limit.
11. Given the PR, when `git diff --name-only origin/main...HEAD` runs, then it lists only this spec and the files named in A to D.
12. Owner check after the merge: a new session no longer loads MEMORY.md.

CI's guard job judges tests 4 and 8: two older done-gate cases in that file need `ps` and fail in the sandbox.

## Security
- An override gives a tool a version it was not built for -> test 3 for typescript-eslint, which `pnpm check` runs. CI does not run Stryker, so for it there is only the TESTED result (question 3).
- New versions get past the supply-chain settings -> those settings do not change; tests 1 and 3.
- A bad value in `settings.json` makes Claude Code reject the whole file, hooks and sandbox included -> tests 4 and 6.
- Code that `pnpm check` runs changes files in CI -> tests 8 and 9, within the limit in C.
- The PR runs its own `ci.yml` and `guard.test.mjs` (S4, an accepted risk) -> no test; the owner reads the whole `.github/` diff.

## Out of scope
Stryker upgrade, the audit level in CI, `.vercel` ignores, done-gate changes, renaming the status skill.

## Open questions (must be empty before building)
1. docs/specs/0-gate-fixes.md and docs/Agent kit.md both say this PR adds the `.vercel` ignores, which are out of scope here, so the Agent kit would be wrong after the merge. Recommended: in the Agent kit, change "until the post-gate kit PR ignores `.vercel`" to "until a later kit PR ignores `.vercel`".
2. Custom subagents load `CLAUDE.md` too, so the reviewer could start its PR comment with "Don't merge yet". Recommended: open the new section with one line, "For the main session, not for subagents."
3. The 0.5 canary, `pnpm test:mutation --mutate src/features/health/get-health.ts`, would show on this branch that Stryker still works, without adding a file. It is a second Terminal command for the owner, because the sandbox blocks the port Stryker opens. Recommended: yes, right after `pnpm install`.
