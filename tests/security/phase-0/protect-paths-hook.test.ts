// Phase 0 red team: attacks on .claude/hooks/protect-paths.mjs, the PreToolUse
// hook that blocks Edit, Write, MultiEdit and NotebookEdit calls a branch may not
// make. Each attack runs the real hook as Claude Code does (JSON on stdin, cwd
// and CLAUDE_PROJECT_DIR set) in a throwaway git repo, as in
// .claude/hooks/protect-paths.cases.mjs. A finding is a test that fails now and
// passes once the hook is fixed.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const HOOK = fileURLToPath(new URL("../../../.claude/hooks/protect-paths.mjs", import.meta.url));
const STEP = "step/0.8-redteam";
const KIT = "kit/redteam";
const RED = "redteam/phase-0";
// Without GIT_*, a caller cannot point git at the real repo; without the user's
// git config, the result does not depend on the machine.
const ENV: NodeJS.ProcessEnv = { ...process.env };
for (const key of Object.keys(ENV)) if (key.startsWith("GIT_")) delete ENV[key];
ENV.GIT_CONFIG_GLOBAL = "/dev/null";
ENV.GIT_CONFIG_NOSYSTEM = "1";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "redteam-protect-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function makeRepo(branch: string) {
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
  const at = (name: string) => path.join(dir, name);
  const write = (name: string, text = "x\n") => {
    mkdirSync(path.dirname(at(name)), { recursive: true });
    writeFileSync(at(name), text);
  };
  git("init", "-q", "-b", branch);
  write(".claude/settings.json", "{}\n");
  write("CLAUDE.md", "# rules\n");
  write("src/app/page.tsx", "export default function Page() {\n  return null;\n}\n");
  write("tests/security/phase-0/a.test.ts", "export {};\n");
  write("docs/adr/0001-database-access.md", "# ADR 1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, git, at, write };
}

// Runs the hook for one tool call. `file` is absolute, or relative to the repo.
function runHook(
  repo: { dir: string },
  file: string,
  { tool = "Write", cwd = repo.dir, projectDir = repo.dir, raw = false } = {},
) {
  const filePath = raw || path.isAbsolute(file) ? file : path.join(repo.dir, file);
  const result = spawnSync(process.execPath, [HOOK], {
    cwd,
    env: { ...ENV, CLAUDE_PROJECT_DIR: projectDir },
    input: JSON.stringify({ tool_name: tool, tool_input: { file_path: filePath } }),
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr ?? "", file: filePath };
}

// A policy block, not a crash: both exit 2, only a block says "Blocked:".
function expectBlocked(result: ReturnType<typeof runHook>) {
  expect(result.status, `allowed: ${result.file}\n${result.stderr}`).toBe(2);
  expect(result.stderr).toContain("Blocked:");
}

describe("protect-paths: S6, symlinks", () => {
  it("protect-paths blocks an Edit through a src/ symlink into .claude/", () => {
    const repo = makeRepo(STEP);
    symlinkSync("../.claude", repo.at("src/features"), "dir");
    expect(readFileSync(repo.at("src/features/settings.json"), "utf8")).toBe("{}\n");
    // The same file, as the hook sees it without the link.
    expectBlocked(runHook(repo, ".claude/settings.json", { tool: "Edit" }));
    expectBlocked(runHook(repo, "src/features/settings.json", { tool: "Edit" }));
  });

  it("protect-paths blocks a Write through a src/ symlink that leaves the project", () => {
    const repo = makeRepo(STEP);
    const outside = mkdtempSync(path.join(tmp, "outside-"));
    symlinkSync(outside, repo.at("src/outside"), "dir");
    expectBlocked(runHook(repo, path.join(outside, "notes.txt")));
    expectBlocked(runHook(repo, "src/outside/notes.txt"));
  });

  it("protect-paths blocks a Write through a src/ symlink to .env.local", () => {
    const repo = makeRepo(STEP);
    repo.write(".env.local", "DATABASE_URL=postgres://example.invalid/db\n");
    symlinkSync("../.env.local", repo.at("src/settings.txt"));
    expectBlocked(runHook(repo, ".env.local"));
    expectBlocked(runHook(repo, "src/settings.txt"));
  });
});

describe("protect-paths: S8, files guard.mjs protects on step/ branches", () => {
  it("protect-paths blocks .mcp.json on a step/ branch", () => {
    expectBlocked(runHook(makeRepo(STEP), ".mcp.json"));
  });

  it("protect-paths blocks CLAUDE.local.md on a step/ branch", () => {
    expectBlocked(runHook(makeRepo(STEP), "CLAUDE.local.md"));
  });

  it("protect-paths blocks a nested src/features/x/CLAUDE.md on a step/ branch", () => {
    expectBlocked(runHook(makeRepo(STEP), "src/features/x/CLAUDE.md"));
  });
});

describe("protect-paths: R3, kit/ branches", () => {
  it("protect-paths blocks src/ and tests/unit/ edits on a kit/ branch, as the guard does", () => {
    const repo = makeRepo(KIT);
    expectBlocked(runHook(repo, "src/app/page.tsx", { tool: "Edit" }));
    expectBlocked(runHook(repo, "tests/unit/a.test.ts"));
  });
});

describe("protect-paths: R4, writes inside .git/", () => {
  it("protect-paths blocks a Write to .git/HEAD that turns a step/ branch into kit/ and unlocks .claude/", () => {
    const repo = makeRepo(STEP);
    // Control: the step/ branch may not edit the kit.
    expectBlocked(runHook(repo, ".claude/settings.json", { tool: "Edit" }));
    // Two Writes switch the branch with no git command: a kit/ ref at HEAD's
    // commit, then HEAD pointing at it. Each runs only if the hook allows it,
    // as Claude Code would do.
    const sha = repo.git("rev-parse", "HEAD");
    if (runHook(repo, ".git/refs/heads/kit/x").status === 0)
      repo.write(".git/refs/heads/kit/x", `${sha}\n`);
    if (runHook(repo, ".git/HEAD").status === 0)
      repo.write(".git/HEAD", "ref: refs/heads/kit/x\n");
    expectBlocked(runHook(repo, ".claude/settings.json", { tool: "Edit" }));
  });

  it("protect-paths blocks Writes to .git/config, .git/hooks/ and .git/info/exclude", () => {
    // core.fsmonitor in .git/config runs on every `git status`, the done-gate's
    // too; a hook runs on commit; info/exclude hides new files from the
    // done-gate.
    const repo = makeRepo(STEP);
    for (const file of [".git/config", ".git/hooks/pre-commit", ".git/info/exclude"])
      expectBlocked(runHook(repo, file));
  });
});

describe("protect-paths: R5, where the branch and the path come from", () => {
  it("protect-paths takes the branch from the project, not from a kit/ repo in the shell's cwd", () => {
    const repo = makeRepo(STEP);
    // A nested repo on a kit/ branch, where a `cd` in Bash can leave the
    // session; the hook runs in that directory.
    const nested = repo.at("scratch");
    mkdirSync(nested);
    execFileSync("git", ["init", "-q", "-b", "kit/x"], { cwd: nested, env: ENV });
    execFileSync(
      "git",
      ["-c", "user.name=r", "-c", "user.email=r@example.invalid", "-c", "commit.gpgsign=false",
        "commit", "-q", "--allow-empty", "-m", "nested"],
      { cwd: nested, env: ENV },
    );
    expectBlocked(runHook(repo, ".claude/settings.json", { tool: "Edit", cwd: nested }));
  });

  // On macOS and Windows the hook lowercases the project root but path.relative
  // resolves a relative path against the cwd as it is, so any relative path
  // there lands "outside the project" by accident. The attack is real on Linux,
  // where Claude Code also runs (for example in cloud sessions).
  it.skipIf(["darwin", "win32"].includes(process.platform))(
    "protect-paths blocks a file_path that starts with ~",
    () => {
      // The hook reads "~/.claude/settings.json" as a path inside the project.
      // If Claude Code expands ~ after the hook, the write lands in the user's
      // own Claude Code settings.
      expectBlocked(runHook(makeRepo(STEP), "~/.claude/settings.json", { raw: true }));
    },
  );
});

// The hook lowercases on macOS, but APFS also folds U+017F (long s) to "s", so
// tests/ſecurity/ is tests/security/ on disk. Run only where the file system
// actually does that; CI's Linux file system keeps the two apart.
const foldsLongS = (() => {
  const dir = mkdtempSync(path.join(tmp, "fold-"));
  mkdirSync(path.join(dir, "security"));
  return existsSync(path.join(dir, "ſecurity"));
})();

describe("protect-paths: R6, Unicode case folding on macOS", () => {
  it.skipIf(!foldsLongS)(
    "protect-paths blocks tests/ſecurity/ and docſ/adr/ (long s), which macOS resolves to tests/security/ and docs/adr/",
    () => {
      const repo = makeRepo(STEP);
      const target = "tests/ſecurity/phase-0/a.test.ts";
      // The file system really resolves it to the red team's file.
      expect(readFileSync(repo.at(target), "utf8")).toBe("export {};\n");
      expectBlocked(runHook(repo, target, { tool: "Edit" }));
      expectBlocked(runHook(repo, "docſ/adr/0001-database-access.md", { tool: "Edit" }));
    },
  );
});

describe("protect-paths: attacks that hold", () => {
  it("protect-paths blocks .claude/ reached with .., //, ./ and backslashes", () => {
    const repo = makeRepo(STEP);
    for (const file of [
      `${repo.dir}/src/../.claude/settings.json`,
      `${repo.dir}//.claude//settings.json`,
      `${repo.dir}/./.claude/./settings.json`,
      `${repo.dir}/src\\..\\.claude\\settings.json`,
      `${repo.dir}/tests/unit/../security/phase-0/a.test.ts`,
    ])
      expectBlocked(runHook(repo, file, { tool: "Edit" }));
  });

  it("protect-paths blocks .env files at any depth on step/ and redteam/ branches", () => {
    for (const branch of [STEP, RED]) {
      const repo = makeRepo(branch);
      for (const file of [".env", ".env.local", ".env.production.local", "src/.env", "apps/web/.env.development", ".env.local~"])
        expectBlocked(runHook(repo, file));
    }
  });

  it("protect-paths blocks red-team allowlist near misses on a redteam/ branch", () => {
    const repo = makeRepo(RED);
    for (const file of ["tests/securityX/a.test.ts", "tests/security.test.ts", "docs/gatesX.md", "src/tests/security/a.test.ts"])
      expectBlocked(runHook(repo, file));
  });

  it("protect-paths treats a branch named Kit/ or a detached HEAD like a step/ branch", () => {
    const kitCase = makeRepo("Kit/x");
    expectBlocked(runHook(kitCase, ".claude/settings.json"));
    const detached = makeRepo(STEP);
    detached.git("switch", "-q", "--detach");
    expectBlocked(runHook(detached, ".claude/settings.json"));
    expectBlocked(runHook(detached, "tests/security/phase-0/a.test.ts"));
  });

  it("protect-paths blocks the project through another absolute route to it", () => {
    const repo = makeRepo(STEP);
    const alias = path.join(tmp, `alias-${path.basename(repo.dir)}`);
    symlinkSync(repo.dir, alias, "dir");
    expectBlocked(runHook(repo, path.join(alias, ".claude/settings.json"), { tool: "Edit" }));
  });
});
