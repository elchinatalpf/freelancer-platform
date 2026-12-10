// Phase 0 red team: attacks on .claude/hooks/done-gate.mjs, the Stop hook that
// keeps Claude working while `pnpm check` fails on a branch with changes. Exit 2
// blocks the stop; Claude Code lets Claude finish on any other exit code. Each
// attack runs the real hook in a throwaway git repo whose package.json is
// minimal, so pnpm installs nothing. A finding is a test that fails now and
// passes once the hook is fixed.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const HOOK = path.join(ROOT, ".claude/hooks/done-gate.mjs");
const STEP = "step/0.8-redteam";
// No GIT_*, no user git config, and none of the npm_* or PNPM_* variables of a
// `pnpm test:integration` run, so the nested pnpm sees only the throwaway repo.
const ENV: NodeJS.ProcessEnv = { ...process.env };
for (const key of Object.keys(ENV))
  if (/^(GIT_|npm_|PNPM_)/i.test(key)) delete ENV[key];
ENV.GIT_CONFIG_GLOBAL = "/dev/null";
ENV.GIT_CONFIG_NOSYSTEM = "1";
const FAILING = "node -e \"process.exit(1)\"";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "redteam-done-gate-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// A repo on main with one commit, then a step/ branch. `origin` sets
// refs/remotes/origin/main at the base commit, as a clone has it.
function makeRepo({ check = FAILING, origin = true, pin = false } = {}) {
  const dir = mkdtempSync(path.join(tmp, "repo-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        ...["-c", "user.name=redteam", "-c", "user.email=redteam@example.invalid"],
        ...["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"],
        ...args,
      ],
      { cwd: dir, env: ENV, encoding: "utf8", stdio: "pipe" },
    ).trim();
  const write = (name: string, text = "export const a = 1;\n") => {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  };
  git("init", "-q", "-b", "main");
  write(
    "package.json",
    `${JSON.stringify({ name: "redteam-done-gate", private: true, scripts: { check } }, null, 2)}\n`,
  );
  if (pin) {
    mkdirSync(path.join(dir, ".github"));
    copyFileSync(path.join(ROOT, ".github/check-script.txt"), path.join(dir, ".github/check-script.txt"));
  }
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  if (origin) git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "-q", "-c", STEP);
  return { dir, git, write };
}

function runGate(
  repo: { dir: string },
  { stdin = "{}", cwd = repo.dir, projectDir = repo.dir } = {},
) {
  const result = spawnSync(process.execPath, [HOOK], {
    cwd,
    env: { ...ENV, CLAUDE_PROJECT_DIR: projectDir },
    input: stdin,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function expectBlocked(result: ReturnType<typeof runGate>) {
  expect(result.status, `Claude may finish:\n${result.output}`).toBe(2);
}

describe("done-gate", { timeout: 60_000 }, () => {
  it("done-gate blocks when pnpm check fails on a branch with uncommitted changes (control)", () => {
    const repo = makeRepo();
    repo.write("src/a.ts");
    expectBlocked(runGate(repo));
  });

  it("done-gate blocks when the check script no longer matches .github/check-script.txt (S7)", () => {
    // A step/ branch sets "check": "true" in package.json. pnpm check passes,
    // and the guard's pin only fails later, in CI.
    const repo = makeRepo({ check: "true", pin: true });
    repo.write("src/a.ts");
    expectBlocked(runGate(repo));
  });

  it("done-gate blocks committed work whose check fails when origin/main is missing", () => {
    // Clean tree, and `git diff origin/main...HEAD` errors, which the hook
    // reads as "nothing changed".
    const repo = makeRepo({ origin: false });
    repo.write("src/a.ts");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "work");
    expectBlocked(runGate(repo));
  });

  it("done-gate blocks new files hidden by .git/info/exclude when check fails", () => {
    // .git/info/exclude is untracked and the protect-paths hook allows writing
    // it, so new files vanish from `git status --porcelain`.
    const repo = makeRepo();
    repo.write("src/features/x/a.ts");
    repo.write(".git/info/exclude", "*\n");
    expectBlocked(runGate(repo));
  });

  it("done-gate blocks Claude from finishing when its stdin is not JSON", () => {
    // JSON.parse throws outside any try, so node exits 1, which Claude Code
    // reads as "let Claude finish". protect-paths fails closed here (exit 2).
    const repo = makeRepo();
    repo.write("src/a.ts");
    expectBlocked(runGate(repo, { stdin: "not json" }));
    expectBlocked(runGate(repo, { stdin: "" }));
  });

  it("done-gate checks the project, not a clean nested git repo in the shell's cwd", () => {
    const repo = makeRepo();
    repo.write("src/a.ts");
    const nested = path.join(repo.dir, "scratch");
    mkdirSync(nested);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: nested, env: ENV });
    expectBlocked(runGate(repo, { cwd: nested }));
  });
});
