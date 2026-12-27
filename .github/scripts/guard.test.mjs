// Tests for guard.mjs, ci.yml and the done-gate hook.
// Run: node --test .github/scripts/guard.test.mjs
// The numbers are the acceptance tests in docs/specs/0.6.md, "gate fix A" and
// "gate fix C" are groups A and C of docs/specs/0-gate-fixes.md, and "post-gate"
// is docs/specs/0-post-gate.md. No dependencies: the guard job installs nothing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  checkModes,
  checkPaths,
  checkRootFiles,
  checkScripts,
  checkToolKeys,
} from "./guard.mjs";

const GUARD = fileURLToPath(new URL("./guard.mjs", import.meta.url));
const REPO_ROOT = new URL("../../", import.meta.url);
const BASE_REPO = "owner/platform";
// Without GIT_* and GITHUB_*, neither a git hook nor the CI job that runs these
// tests can point the throwaway repos, or the guard, at the real ones.
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(GIT|GITHUB)_/.test(key)),
);

const SCRIPTS = {
  check: "pnpm typecheck && pnpm lint && pnpm format:check",
  typecheck: "tsc --noEmit",
  lint: "eslint",
  "format:check": "prettier --check .",
  "test:integration": "vitest run --project integration",
  "test:e2e": "playwright test",
  dev: "next dev",
};
const PINNED = `check: ${SCRIPTS.check}
typecheck: ${SCRIPTS.typecheck}
lint: ${SCRIPTS.lint}
format:check: ${SCRIPTS["format:check"]}
test:integration: ${SCRIPTS["test:integration"]}
test:e2e: ${SCRIPTS["test:e2e"]}
`;
const packageJson = (changes = {}) =>
  JSON.stringify({ scripts: { ...SCRIPTS, ...changes } });

// Throwaway repos, built as in .claude/hooks/protect-paths.cases.mjs.
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "guard-")));
after(() => rmSync(tmp, { recursive: true, force: true }));

function makeRepo(files = {}) {
  const dir = mkdtempSync(path.join(tmp, "repo-"));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        ...["-c", "user.name=guard", "-c", "user.email=guard@example.invalid"],
        ...["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"],
        ...args,
      ],
      { cwd: dir, env: ENV, encoding: "utf8", stdio: "pipe" },
    ).trim();
  const write = (file, text = "x\n") => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", message);
  };

  git("init", "-q", "-b", "main");
  const base = {
    "package.json": packageJson(),
    ".github/check-script.txt": PINNED,
    ...files,
  };
  for (const [file, text] of Object.entries(base)) write(file, text);
  commit("base");
  return { dir, git, write, commit };
}

// Leaves HEAD where CI has it: a detached merge of `branch` into main. Returns
// the branch's head SHA, which the event carries.
function mergeCommit(repo, branch) {
  const head = repo.git("rev-parse", branch);
  repo.git("switch", "-q", "--detach", "main");
  repo.git("merge", "-q", "--no-ff", "-m", "merge", branch);
  return head;
}

// A pull request from `branch` that makes `change`.
function pullRequest(branch, change, files) {
  const repo = makeRepo(files);
  repo.git("switch", "-q", "-c", branch);
  change(repo);
  repo.commit("change");
  return { repo, branch, head: mergeCommit(repo, branch) };
}

const adds =
  (...files) =>
  (repo) => {
    for (const file of files) repo.write(file);
  };

let events = 0;
// Runs the guard as the guard job does. `headRepo: null` is a deleted fork.
function runGuard(
  { repo, branch, head },
  { event = "pull_request", headRepo = BASE_REPO } = {},
) {
  const eventPath = path.join(tmp, `event-${++events}.json`);
  const headRepository = headRepo && { full_name: headRepo };
  const payload =
    event === "push"
      ? { ref: "refs/heads/main" }
      : {
          pull_request: {
            head: { ref: branch, sha: head, repo: headRepository },
          },
        };
  writeFileSync(eventPath, JSON.stringify(payload));
  const result = spawnSync(process.execPath, [GUARD], {
    cwd: repo.dir,
    env: {
      ...ENV,
      GITHUB_EVENT_NAME: event,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: BASE_REPO,
    },
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function passes(result) {
  assert.equal(result.status, 0, result.output);
}

// A crash exits non-zero too, so a failure counts only with the right reason.
function fails(result, ...reasons) {
  assert.equal(result.status, 1, result.output);
  for (const reason of reasons) assert.match(result.output, reason);
}

const rejected = (branch, file) => {
  const messages = checkPaths(branch, [file]);
  assert.equal(messages.length, 1, `${branch} ${file}: ${messages}`);
};
const allowed = (branch, ...files) =>
  assert.deepEqual(checkPaths(branch, files), []);

// One message for each name, in order, and no other.
const violations = (pkg, pinned, ...names) => {
  const messages = checkScripts(pkg, pinned);
  assert.equal(messages.length, names.length, messages.join("\n"));
  names.forEach((name, i) =>
    assert.ok(messages[i].includes(`"${name}"`), messages[i]),
  );
};
const repoFile = (file) => readFileSync(new URL(file, REPO_ROOT), "utf8");

describe("acceptance test 2: branch rules", () => {
  it("step/ touching tests/security fails", () =>
    rejected("step/1.1-x", "tests/security/probe.test.ts"));
  it("step/ touching .github fails", () =>
    rejected("step/1.1-x", ".github/workflows/ci.yml"));
  it("redteam/ touching src fails", () =>
    rejected("redteam/phase-1", "src/app/page.tsx"));
  it("kit/ touching .claude passes", () =>
    allowed("kit/x", ".claude/settings.json"));
  it("kit/ touching src fails", () => rejected("kit/x", "src/app/page.tsx"));
  it("an unknown prefix fails", () => {
    rejected("dependabot/npm/next", "package.json");
    rejected("main", "README.md");
    rejected("Step/1.1-x", "README.md");
  });

  it("step/ may change app code, unit tests, docs and package.json", () =>
    allowed(
      "step/1.1-x",
      "src/app/page.tsx",
      "tests/unit/a.test.ts",
      "docs/specs/1.1.md",
      "package.json",
    ));
  it("step/ fails on each protected place, in any case", () => {
    for (const file of [
      ".claude/settings.json",
      "docs/adr/0001-database-access.md",
      "CLAUDE.md",
      ".Claude/settings.json",
      "Docs/ADR/new.md",
      ".GitHub/workflows/ci.yml",
      "src/claude.md",
      // A symlink or submodule shows up as the folder's own name.
      "tests/security",
    ])
      rejected("step/1.1-x", file);
  });
  it("redteam/ may change security tests and gate reports only", () => {
    allowed(
      "redteam/phase-1",
      "tests/security/probe.test.ts",
      "docs/gates/phase-1-redteam.md",
    );
    rejected("redteam/phase-1", "tests/unit/a.test.ts");
    rejected("redteam/phase-1", "tests/security-notes.md");
  });
  for (const name of [
    "pnpm-workspace.yaml",
    ".npmrc",
    ".pnpmfile.cjs",
    ".pnpmfile.mjs",
  ]) {
    it(`${name} fails on step/ at any depth and passes on kit/`, () => {
      for (const file of [name, `src/x/${name}`, name.toUpperCase()])
        rejected("step/1.1-x", file);
      allowed("kit/x", name, `docs/${name}`);
    });
  }
  it("kit/ fails on anything under tests/, in any case", () => {
    rejected("kit/x", "tests/unit/a.test.ts");
    rejected("kit/x", "Src/a.ts");
  });
  it("gives one message per violation", () => {
    const files = ["src/a.ts", "README.md", "tests/b.ts"];
    assert.equal(checkPaths("kit/x", files).length, 2);
  });
});

describe("acceptance test 2: pinned scripts", () => {
  it("passes when check and the scripts it calls match their pins", () =>
    violations(packageJson(), PINNED));
  it("a changed scripts.check fails", () =>
    violations(packageJson({ check: "pnpm typecheck" }), PINNED, "check"));
  it("a changed lint fails", () =>
    violations(packageJson({ lint: "eslint --quiet" }), PINNED, "lint"));
  it("check calls a script that isn't pinned, and it fails", () => {
    const check = `${SCRIPTS.check} && pnpm knip`;
    const pinned = PINNED.replace(SCRIPTS.check, check);
    violations(packageJson({ check, knip: "knip" }), pinned, "knip");
  });
  it("a pinned script changed to `true` fails", () =>
    violations(packageJson({ typecheck: "true" }), PINNED, "typecheck"));

  it("check itself must be pinned", () =>
    violations(packageJson(), PINNED.replace(/^check: .*\n/, ""), "check"));
  it("a script that check calls must exist", () =>
    violations(packageJson({ lint: undefined }), PINNED, "lint"));
  it("package.json without check fails", () =>
    violations(packageJson({ check: undefined }), PINNED, "check"));
  it("a pin line it cannot read fails", () => {
    const messages = checkScripts(packageJson(), `${PINNED}lint=eslint\n`);
    assert.equal(messages.length, 1, messages.join("\n"));
  });
  it("a script pinned twice fails", () =>
    violations(packageJson(), `${PINNED}lint: true\n`, "lint"));
  it("a precheck script fails", () =>
    violations(packageJson({ precheck: "true" }), PINNED, "precheck"));
  it("a postlint script fails", () =>
    violations(packageJson({ postlint: "true" }), PINNED, "postlint"));
  it("a script that only looks like one of those passes", () =>
    violations(
      packageJson({ predev: "true", "prepare:x": "true", "lint:post": "true" }),
      PINNED,
    ));
  it("the repository's package.json matches .github/check-script.txt", () =>
    violations(repoFile("package.json"), repoFile(".github/check-script.txt")));
});

describe("acceptance test 3: pull requests in throwaway repos", () => {
  const kitChange = () =>
    pullRequest("kit/x", adds(".claude/settings.json", "docs/note.md"));

  it("a PR from this repository that keeps the rules passes", () => {
    passes(runGuard(kitChange()));
    passes(runGuard(pullRequest("step/1.1-x", adds("src/a.ts"))));
  });
  it("a PR from a fork fails", () =>
    fails(
      runGuard(kitChange(), { headRepo: "someone/fork" }),
      /another repository/,
    ));
  it("a PR whose head repo is gone fails", () =>
    fails(
      runGuard(kitChange(), { headRepo: null }),
      /head repository is missing/,
    ));

  it("git mv out of tests/security/ fails on step/", () => {
    const pr = pullRequest(
      "step/1.1-x",
      (repo) => {
        repo.write("tests/unit/keep.ts");
        repo.git("mv", "tests/security/a.ts", "tests/unit/a.ts");
      },
      { "tests/security/a.ts": "export const probe = 1;\n" },
    );
    fails(runGuard(pr), /"tests\/security\/a\.ts"/);
  });
  it("a non-ASCII name under tests/security/ fails on step/", () => {
    const pr = pullRequest("step/1.1-x", adds("tests/security/é.ts"));
    fails(runGuard(pr), /"tests\/security\//);
  });
  for (const branch of ["step/1.1-x", "redteam/phase-1"]) {
    it(`Tests/Security/x.ts fails on ${branch}`, () => {
      const pr = pullRequest(branch, adds("Tests/Security/x.ts"));
      fails(runGuard(pr), /"Tests\/Security\/x\.ts"/);
    });
  }
  for (const file of [
    "src/features/x/CLAUDE.md",
    "docs/CLAUDE.local.md",
    ".mcp.json",
    "src/.mcp.json",
  ]) {
    it(`${file} fails on step/`, () => {
      const result = runGuard(pullRequest("step/1.1-x", adds(file)));
      fails(result, /may not change/);
      assert.ok(result.output.includes(`"${file}"`), result.output);
    });
  }

  it("a scriptShell added to pnpm-workspace.yaml fails on step/ only", () => {
    const files = { "pnpm-workspace.yaml": "engineStrict: true\n" };
    const change = (repo) =>
      repo.write(
        "pnpm-workspace.yaml",
        "engineStrict: true\nscriptShell: /usr/bin/true\n",
      );
    fails(
      runGuard(pullRequest("step/1.1-x", change, files)),
      /may not change "pnpm-workspace\.yaml"/,
    );
    passes(runGuard(pullRequest("kit/x", change, files)));
  });

  it("a push checks only the pinned scripts", () => {
    // HEAD is a plain commit that changes tests/security/: no path rule applies.
    const repo = makeRepo({ "tests/security/a.ts": "x\n" });
    passes(runGuard({ repo }, { event: "push" }));
    repo.write("package.json", packageJson({ lint: "true" }));
    repo.commit("weaken lint");
    fails(runGuard({ repo }, { event: "push" }), /"lint" differs/);
  });
  it("a PR checks the pinned scripts too", () => {
    const pr = pullRequest("kit/x", (repo) =>
      repo.write("package.json", packageJson({ lint: "true" })),
    );
    fails(runGuard(pr), /"lint" differs/);
  });

  it("a merge commit of another head fails", () => {
    const pr = pullRequest("kit/x", adds("docs/note.md"));
    fails(
      runGuard({ ...pr, head: "0".repeat(40) }),
      /not the merge commit of the pull request/,
    );
  });
  it("a HEAD that is not a merge commit fails", () => {
    const pr = pullRequest("kit/x", adds("docs/note.md"));
    pr.repo.git("switch", "-q", "kit/x");
    fails(runGuard(pr), /not the merge commit of the pull request/);
  });
  it("an empty list of changes fails", () =>
    fails(runGuard(pullRequest("kit/x", () => {})), /no changed file/));
  it("fails when git fails", () => {
    const dir = mkdtempSync(path.join(tmp, "no-git-"));
    writeFileSync(path.join(dir, "package.json"), packageJson());
    mkdirSync(path.join(dir, ".github"));
    writeFileSync(path.join(dir, ".github/check-script.txt"), PINNED);
    const pr = { repo: { dir }, branch: "kit/x", head: "0".repeat(40) };
    fails(runGuard(pr), /not a git repository/);
  });
  it("an event it has no rules for fails", () =>
    fails(
      runGuard(kitChange(), { event: "workflow_dispatch" }),
      /no rules for the event/,
    ));

  it("a branch that merged main lists only its own changes", () => {
    const repo = makeRepo();
    repo.git("switch", "-q", "-c", "step/1.1-x");
    repo.write("src/a.ts");
    repo.commit("own change");
    repo.git("switch", "-q", "main");
    repo.write("tests/security/probe.ts");
    repo.commit("a red-team test lands on main");
    repo.git("switch", "-q", "step/1.1-x");
    repo.git("merge", "-q", "--no-edit", "main");
    const head = mergeCommit(repo, "step/1.1-x");
    passes(runGuard({ repo, branch: "step/1.1-x", head }));
  });
  it(".gitmodules cannot hide a changed submodule", () => {
    const repo = makeRepo();
    // An index entry only, so `git add -A` must not run after this.
    const submodule = (sha) =>
      repo.git(
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${sha},tests/security`,
      );
    repo.write(
      ".gitmodules",
      '[submodule "x"]\n\tpath = tests/security\n\turl = ./x\n\tignore = all\n',
    );
    repo.git("add", ".gitmodules");
    submodule(repo.git("rev-parse", "HEAD"));
    repo.git("commit", "-q", "-m", "a submodule on main");
    repo.git("switch", "-q", "-c", "step/1.1-x");
    submodule(repo.git("rev-parse", "HEAD"));
    repo.git("commit", "-q", "-m", "move the submodule");
    const head = mergeCommit(repo, "step/1.1-x");
    fails(runGuard({ repo, branch: "step/1.1-x", head }), /"tests\/security"/);
  });
});

const INSTALL_SCRIPTS = [
  "pnpm:devPreinstall",
  "preinstall",
  "install",
  "postinstall",
  "prepare",
];

describe("gate fix A: pins and install scripts", () => {
  it("the repository pins test:integration and test:e2e", () => {
    const pinned = repoFile(".github/check-script.txt");
    assert.match(pinned, /^test:integration: /m);
    assert.match(pinned, /^test:e2e: /m);
  });
  for (const name of ["test:integration", "test:e2e"]) {
    it(`a changed ${name} fails`, () =>
      violations(packageJson({ [name]: "true" }), PINNED, name));
    it(`a pinned ${name} missing from package.json fails`, () =>
      violations(packageJson({ [name]: undefined }), PINNED, name));
    it(`a pre${name} script fails`, () =>
      violations(
        packageJson({ [`pre${name}`]: "true" }),
        PINNED,
        `pre${name}`,
      ));
  }

  const lifecycle = INSTALL_SCRIPTS.flatMap((name) => [
    name,
    `pre${name}`,
    `post${name}`,
  ]);
  for (const name of new Set(lifecycle))
    it(`a ${name} script fails`, () =>
      violations(packageJson({ [name]: "true" }), PINNED, name));

  for (const name of ["__proto__", "constructor", "prototype"])
    it(`a script named ${name} fails`, () =>
      violations(packageJson({ [name]: "true" }), PINNED, name));

  it("an install script fails on kit/ and on a push too", () => {
    const text = packageJson({ prepare: "true" });
    const change = (repo) => repo.write("package.json", text);
    fails(runGuard(pullRequest("kit/x", change)), /"prepare"/);
    const repo = makeRepo({ "package.json": text });
    fails(runGuard({ repo }, { event: "push" }), /"prepare"/);
  });
});

const ESLINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".eslintrc",
  ".eslintrc.json",
];
// Prettier 3.10.1's CONFIG_FILES, without package.json.
const PRETTIER_CONFIGS = [
  "package.yaml",
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.json5",
  ".prettierrc.js",
  "prettier.config.js",
  ".prettierrc.ts",
  "prettier.config.ts",
  ".prettierrc.mjs",
  "prettier.config.mjs",
  ".prettierrc.mts",
  "prettier.config.mts",
  ".prettierrc.cjs",
  "prettier.config.cjs",
  ".prettierrc.cts",
  "prettier.config.cts",
  ".prettierrc.toml",
];
// knip 6.48.0's KNIP_CONFIG_LOCATIONS.
const KNIP_CONFIGS = [
  "knip.json",
  "knip.jsonc",
  ".knip.json",
  ".knip.jsonc",
  "knip.ts",
  "knip.js",
  "knip.config.ts",
  "knip.config.js",
];
const ROOT_CONFIGS = [
  ...ESLINT_CONFIGS,
  "tsconfig.json",
  "tsconfig.build.json",
  "vitest.config.ts",
  "vitest.unit.config.ts",
  "vitest.workspace.ts",
  "vite.config.ts",
  "vite.config.mjs",
  "playwright.config.ts",
  "playwright.config.mjs",
  ".prettierignore",
  ...PRETTIER_CONFIGS,
  ...KNIP_CONFIGS,
  ".gitignore",
];
// These are protected in every folder too.
const NESTED_CONFIGS = [
  ...ESLINT_CONFIGS,
  ...PRETTIER_CONFIGS,
  ".gitignore",
  "tsconfig.json",
  "tsconfig.build.json",
];

describe("gate fix A: configs that decide what the checks cover", () => {
  for (const name of ROOT_CONFIGS)
    it(`${name} fails on step/ and passes on kit/`, () => {
      rejected("step/1.1-x", name);
      allowed("kit/x", name);
    });
  // kit/ may not touch src/ at all, so its nested case sits under docs/.
  for (const name of NESTED_CONFIGS)
    it(`a nested ${name} fails on step/ and passes on kit/`, () => {
      rejected("step/1.1-x", `src/${name}`);
      rejected("step/1.1-x", `src/x/${name}`);
      allowed("kit/x", `docs/x/${name}`);
    });
  it("a config name in another case fails on step/", () => {
    for (const file of [
      "ESLint.config.js",
      "TSConfig.json",
      "Vitest.Config.ts",
      "Playwright.config.ts",
      "Knip.JSON",
      "src/.PrettierRC",
      "src/.GitIgnore",
    ])
      rejected("step/1.1-x", file);
  });
  it("step/ may change files these rules do not name", () =>
    allowed(
      "step/1.1-x",
      "package.json",
      "next.config.ts",
      "stryker.config.mjs",
      "src/x/knip.json", // knip reads only the root one
      "src/features/x/eslint-notes.ts",
    ));
  it("tests/tsconfig.json fails on step/", () => {
    rejected("step/1.1-x", "tests/tsconfig.json");
    rejected("step/1.1-x", "tests/e2e/tsconfig.e2e.json");
    allowed("kit/x", "docs/tsconfig.json");
    // kit/ may not change tests/ at all (decision 2), a tsconfig included.
    rejected("kit/x", "tests/tsconfig.json");
  });
  it("renaming a config away or into place fails on step/", () => {
    const away = pullRequest(
      "step/1.1-x",
      (repo) => repo.git("mv", "eslint.config.mjs", "old.mjs"),
      { "eslint.config.mjs": "export default [];\n" },
    );
    fails(runGuard(away), /"eslint\.config\.mjs"/);
    const into = pullRequest(
      "step/1.1-x",
      (repo) => repo.git("mv", "notes.json", "knip.json"),
      { "notes.json": "{}\n" },
    );
    fails(runGuard(into), /"knip\.json"/);
  });

  const ignoreEdits = {
    // Not "*": a new file that ignores itself is never committed.
    added: [null, (repo, file) => repo.write(file, "generated\n")],
    changed: ["dist\n", (repo, file) => repo.write(file, "*\n")],
    removed: ["dist\n", (repo, file) => rmSync(path.join(repo.dir, file))],
  };
  for (const [what, [before, change]] of Object.entries(ignoreEdits))
    it(`a .gitignore ${what} fails on step/ and passes on kit/`, () => {
      const run = (branch, file) =>
        runGuard(
          pullRequest(
            branch,
            (repo) => change(repo, file),
            before === null ? {} : { [file]: before },
          ),
        );
      for (const file of [".gitignore", "src/x/.gitignore"]) {
        const result = run("step/1.1-x", file);
        fails(result, /may not change/);
        assert.ok(result.output.includes(`"${file}"`), result.output);
      }
      passes(run("kit/x", ".gitignore"));
      passes(run("kit/x", "docs/x/.gitignore"));
    });
});

describe("gate fix A: tool and toolchain settings in package.json", () => {
  const manifest = (extra = {}) =>
    JSON.stringify({ ...JSON.parse(packageJson()), ...extra });
  const settings = {
    prettier: [{ semi: true }, { requirePragma: true }],
    knip: [{ entry: ["a.ts"] }, { ignore: ["**"] }],
    eslintConfig: [{ root: true }, { ignorePatterns: ["*"] }],
    packageManager: ["pnpm@12.23.0", "pnpm@12.0.0"],
    devEngines: [
      { runtime: { name: "node", version: "26" } },
      { runtime: { name: "node", version: "20" } },
    ],
    engines: [{ node: ">=26 <27" }, { node: ">=20" }],
  };

  for (const [key, [first, second]] of Object.entries(settings)) {
    const edits = {
      adding: [manifest(), manifest({ [key]: first })],
      changing: [manifest({ [key]: first }), manifest({ [key]: second })],
      removing: [manifest({ [key]: first }), manifest()],
    };
    for (const [what, [before, after]] of Object.entries(edits))
      it(`${what} the ${key} key fails on step/ and passes on kit/`, () => {
        const messages = checkToolKeys(before, after);
        assert.equal(messages.length, 1, messages.join("\n"));
        assert.ok(messages[0].includes(`"${key}"`), messages[0]);
        const change = (repo) => repo.write("package.json", after);
        const files = { "package.json": before };
        fails(
          runGuard(pullRequest("step/1.1-x", change, files)),
          new RegExp(`"package\\.json".*"${key}"`),
        );
        passes(runGuard(pullRequest("kit/x", change, files)));
      });
  }

  it("gives one message per key, and a deleted file removes its keys", () => {
    const all = manifest(
      Object.fromEntries(
        Object.entries(settings).map(([key, [first]]) => [key, first]),
      ),
    );
    assert.equal(checkToolKeys(null, all).length, 6);
    assert.equal(checkToolKeys(all, null).length, 6);
    assert.deepEqual(checkToolKeys(null, manifest()), []);
  });
  it("a new src/x/package.json with a prettier key fails on step/", () => {
    const change = (repo) =>
      repo.write("src/x/package.json", '{ "prettier": {} }\n');
    fails(
      runGuard(pullRequest("step/1.1-x", change)),
      /"src\/x\/package\.json".*"prettier"/,
    );
  });
  it("a package.json change that leaves those keys alone passes", () => {
    const before = manifest({ prettier: "shared", knip: {} });
    const after = manifest({
      prettier: "shared",
      knip: {},
      dependencies: { zod: "4" },
    });
    assert.deepEqual(checkToolKeys(before, after), []);
    const change = (repo) => repo.write("package.json", after);
    const files = { "package.json": before };
    passes(runGuard(pullRequest("step/1.1-x", change, files)));
  });
  it("a package.json it cannot read fails on step/", () => {
    const change = (repo) => repo.write("src/x/package.json", "{\n");
    fails(
      runGuard(pullRequest("step/1.1-x", change)),
      /"src\/x\/package\.json" is not valid JSON/,
    );
  });
});

describe("gate fix A: symlinks, submodules and nested kit files", () => {
  const link = (name, target) => (repo) => {
    mkdirSync(path.dirname(path.join(repo.dir, name)), { recursive: true });
    symlinkSync(target, path.join(repo.dir, name));
  };

  it("checkModes rejects symlinks and submodules only", () => {
    const modes = ["100644", "100755", "000000", "120000", "160000"];
    const messages = checkModes(
      modes.map((mode) => ({ path: `docs/${mode}`, mode })),
    );
    assert.equal(messages.length, 2, messages.join("\n"));
    assert.match(messages[0], /symlink.*"docs\/120000"/);
    assert.match(messages[1], /submodule.*"docs\/160000"/);
  });

  for (const [branch, name, target] of [
    ["step/1.1-x", "src/features/link", "../../.claude"],
    ["step/1.1-x", "src/features/home", "../../../.."],
    ["kit/x", "docs/link", "../.claude"],
    ["redteam/phase-1", "tests/security/link", "../../src"],
  ])
    it(`a symlink ${name} -> ${target} fails on ${branch}`, () =>
      fails(runGuard(pullRequest(branch, link(name, target))), /symlink/));

  // A pull request from kit/x on a main that already holds a symlink.
  const onLinkedMain = (change) => {
    const repo = makeRepo({ "docs/a.md": "a\n" });
    link("docs/link", "a.md")(repo);
    repo.commit("a link on main");
    repo.git("switch", "-q", "-c", "kit/x");
    change(repo);
    repo.commit("change");
    return { repo, branch: "kit/x", head: mergeCommit(repo, "kit/x") };
  };
  const unlink = (repo) => rmSync(path.join(repo.dir, "docs/link"));

  it("retargeting a symlink fails", () => {
    const pr = onLinkedMain((repo) => {
      unlink(repo);
      link("docs/link", "../.claude")(repo);
    });
    fails(runGuard(pr), /symlink.*"docs\/link"/);
  });
  it("removing a symlink passes", () => passes(runGuard(onLinkedMain(unlink))));
  it("a file replaced by a symlink fails", () => {
    const change = (repo) => {
      rmSync(path.join(repo.dir, "docs/a.md"));
      link("docs/a.md", "../.claude")(repo);
    };
    const files = { "docs/a.md": "a\n" };
    fails(
      runGuard(pullRequest("kit/x", change, files)),
      /symlink.*"docs\/a\.md"/,
    );
  });
  it("a submodule fails on kit/", () => {
    const repo = makeRepo();
    repo.git("switch", "-q", "-c", "kit/x");
    // An index entry only, so `git add -A` must not run after this.
    const sha = repo.git("rev-parse", "HEAD");
    repo.git("update-index", "--add", "--cacheinfo", `160000,${sha},docs/sub`);
    repo.git("commit", "-q", "-m", "a submodule");
    const head = mergeCommit(repo, "kit/x");
    fails(runGuard({ repo, branch: "kit/x", head }), /submodule.*"docs\/sub"/);
  });

  it("a .claude/ folder at any depth fails on step/", () => {
    for (const file of [
      "src/x/.claude/a.md",
      "src/x/.Claude/a.md",
      "docs/.claude/skills/ship/SKILL.md",
      "src/x/.claude",
    ])
      rejected("step/1.1-x", file);
  });
  it("redteam/ fails on kit files inside its own folders", () => {
    for (const file of [
      "tests/security/x/CLAUDE.md",
      "tests/security/x/CLAUDE.local.md",
      "tests/security/.claude/a.md",
      "tests/security/.npmrc",
      "docs/gates/.mcp.json",
    ])
      rejected("redteam/phase-1", file);
  });
});

describe("gate fix A: a root binding.gyp", () => {
  const REASON = /would run a build on every install/;

  it("checkRootFiles rejects that name only, in any case", () => {
    const names = ["package.json", "binding.gyp.md", "src"];
    assert.deepEqual(checkRootFiles(names), []);
    for (const name of ["binding.gyp", "Binding.GYP"]) {
      const messages = checkRootFiles([...names, name]);
      assert.equal(messages.length, 1, messages.join("\n"));
      assert.ok(messages[0].includes(`"${name}"`), messages[0]);
    }
  });
  for (const branch of ["step/1.1-x", "kit/x", "redteam/phase-1"])
    it(`fails on ${branch}`, () =>
      fails(runGuard(pullRequest(branch, adds("binding.gyp"))), REASON));
  it("fails on a push too", () => {
    const repo = makeRepo({ "binding.gyp": "{}\n" });
    fails(runGuard({ repo }, { event: "push" }), REASON);
  });
  it("a pull request that removes it passes", () => {
    const change = (repo) => rmSync(path.join(repo.dir, "binding.gyp"));
    const files = { "binding.gyp": "{}\n" };
    passes(runGuard(pullRequest("kit/x", change, files)));
  });
  it("one below the root passes", () =>
    passes(runGuard(pullRequest("kit/x", adds("docs/x/binding.gyp")))));
});

// A Mac treats \u017f (long s) as "s", though toLowerCase() leaves it as it is.
describe("gate fix A: names compared after a case fold", () => {
  for (const [branch, file] of [
    ["step/1.1-x", "tests/\u017fecurity/x.test.ts"],
    ["step/1.1-x", ".mcp.j\u017fon"],
    ["step/1.1-x", "t\u017fconfig.json"],
    ["redteam/phase-1", "docs/gates/.mcp.j\u017fon"],
    ["kit/x", "\u017frc/a.ts"],
  ])
    it(`${file} fails on ${branch}`, () => rejected(branch, file));

  it("the tool keys of a package.j\u017fon are checked on step/", () => {
    const change = (repo) =>
      repo.write("src/x/package.j\u017fon", '{ "prettier": {} }\n');
    fails(
      runGuard(pullRequest("step/1.1-x", change)),
      /"src\/x\/package\.j\u017fon".*"prettier"/,
    );
  });
});

// Once a migration is on main it may have run on Neon, so a change to it would
// never reach that database. protect-paths.mjs has the same rule for file edits.
describe("step 1.3: a migration on main stays as it is", () => {
  const FILE = "drizzle/0000_init.sql";
  const files = { [FILE]: "select 1;\n", "drizzle/meta/_journal.json": "{}\n" };
  const onMain = (file) =>
    new RegExp(`"${file.replaceAll(".", "\\.")}" is on main`);
  const remove = (repo, file = FILE) => rmSync(path.join(repo.dir, file));
  const CHANGES = {
    changed: (repo) => repo.write(FILE, "select 2;\n"),
    renamed: (repo) => repo.git("mv", FILE, "drizzle/0000_other.sql"),
    "moved out of drizzle/": (repo) => {
      repo.write("docs/keep.md");
      repo.git("mv", FILE, "docs/0000_init.sql");
    },
    deleted: (repo) => remove(repo),
    "made executable": (repo) => chmodSync(path.join(repo.dir, FILE), 0o755),
    "replaced by a link": (repo) => {
      remove(repo);
      symlinkSync("meta/_journal.json", path.join(repo.dir, FILE));
    },
  };
  for (const branch of ["step/1.3-x", "kit/x", "redteam/phase-1"])
    for (const [what, change] of Object.entries(CHANGES))
      it(`one that is ${what} fails on ${branch}`, () =>
        fails(runGuard(pullRequest(branch, change, files)), onMain(FILE)));

  it("one in a subfolder or in capitals counts too", () => {
    for (const file of ["drizzle/old/0000_a.sql", "Drizzle/0000_A.SQL"]) {
      const pr = pullRequest("step/1.3-x", (repo) => remove(repo, file), {
        [file]: "select 1;\n",
      });
      fails(runGuard(pr), onMain(file));
    }
  });
  it("a new one passes, also when a later commit edits it", () => {
    const pr = pullRequest(
      "step/1.3-x",
      (repo) => {
        repo.write("drizzle/0001_pages.sql", "select 1;\n");
        repo.commit("generated");
        repo.write("drizzle/0001_pages.sql", "select 2;\n");
      },
      files,
    );
    passes(runGuard(pr));
  });
  it("drizzle-kit's own files and SQL elsewhere may change", () => {
    const pr = pullRequest(
      "step/1.3-x",
      (repo) => {
        repo.write("drizzle/meta/_journal.json", '{ "entries": [] }\n');
        repo.write("src/server/db/roles.sql", "select 2;\n");
      },
      { ...files, "src/server/db/roles.sql": "select 1;\n" },
    );
    passes(runGuard(pr));
  });
  describe("and so does its entry in Drizzle's journal", () => {
    const JOURNAL = "drizzle/meta/_journal.json";
    const entry = (idx, when) => ({ idx, when, tag: `000${idx}_x` });
    const journal = (...entries) =>
      JSON.stringify({ version: "7", dialect: "postgresql", entries });
    const [first, second] = [entry(0, 100), entry(1, 200)];
    const base = { [JOURNAL]: journal(first, second) };
    const run = (branch, change) => runGuard(pullRequest(branch, change, base));
    const writes = (text) => (repo) => repo.write(JOURNAL, text);
    const WRONG = {
      "a later time": writes(journal(first, entry(1, 300))),
      "a removed entry": writes(journal(first)),
      "another order": writes(journal(second, first)),
      "an entry put before it": writes(journal(entry(2, 50), first, second)),
      "no entries": writes("{}"),
      "a deleted journal": (repo) => remove(repo, JOURNAL),
    };
    for (const branch of ["step/1.3-x", "kit/x", "redteam/phase-1"])
      for (const [what, change] of Object.entries(WRONG))
        it(`${what} fails on ${branch}`, () =>
          fails(run(branch, change), /_journal\.json" must keep the entries/));

    it("a journal it cannot read fails", () => {
      for (const text of ["{ not json", "null", '{ "entries": 1 }'])
        fails(
          run("step/1.3-x", writes(text)),
          /_journal\.json" cannot be read/,
        );
    });
    it("a new entry after them passes, whatever the layout", () => {
      const text = JSON.parse(journal(first, second, entry(2, 300)));
      const change = writes(JSON.stringify(text, null, 2));
      passes(run("step/1.3-x", change));
    });
    it("the first journal passes", () =>
      passes(
        runGuard(pullRequest("step/1.3-x", writes(journal(first, second)))),
      ));
  });
  it("a migration that reached main after the branch began counts", () => {
    const repo = makeRepo();
    repo.git("switch", "-q", "-c", "step/1.3-x");
    repo.write("src/a.ts");
    repo.commit("own change");
    repo.git("switch", "-q", "main");
    repo.write(FILE, "select 1;\n");
    repo.commit("a migration lands on main");
    repo.git("switch", "-q", "step/1.3-x");
    repo.git("merge", "-q", "--no-edit", "main");
    const run = () => {
      const head = mergeCommit(repo, "step/1.3-x");
      return runGuard({ repo, branch: "step/1.3-x", head });
    };
    passes(run());
    repo.git("switch", "-q", "step/1.3-x");
    repo.write(FILE, "select 2;\n");
    repo.commit("change it");
    fails(run(), onMain(FILE));
  });
});

// The Stop hook, run as Claude Code runs it, from a copy inside a throwaway
// project on a step/ branch. HOME is a temporary folder, so no case touches the
// real ~/.claude/settings.json.
describe("gate fix C: done-gate", () => {
  const HOOK = ".claude/hooks/done-gate.mjs";
  const CHECK = "node check.mjs";
  const FAILS = "process.exit(1);";
  const HOME_SETTINGS = "~/.claude/settings.json";

  // `check` is the body of check.mjs, which `pnpm check` runs. `without` names
  // files the project does not have. `work` leaves an uncommitted file.
  function project({
    check = "",
    files = {},
    without = [],
    origin = true,
    work = true,
  } = {}) {
    const repo = makeRepo({
      "package.json": JSON.stringify({ scripts: { check: CHECK } }),
      ".github/check-script.txt": `check: ${CHECK}\n`,
      ".github/scripts/guard.mjs": repoFile(".github/scripts/guard.mjs"),
      [HOOK]: repoFile(HOOK),
      ".claude/settings.json": "{}\n",
      "check.mjs": `import * as fs from "node:fs";\n${check}\n`,
      ...files,
    });
    for (const file of without) rmSync(path.join(repo.dir, file));
    repo.commit("without");
    if (origin) repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
    repo.git("switch", "-q", "-c", "step/1.1-x");
    if (work) repo.write("src/a.ts");
    const home = mkdtempSync(path.join(tmp, "home-"));
    const at = (file) =>
      file.startsWith("~/")
        ? path.join(home, file.slice(2))
        : path.resolve(repo.dir, file);
    const put = (file, text = "x\n") => {
      mkdirSync(path.dirname(at(file)), { recursive: true });
      writeFileSync(at(file), text);
    };
    return { ...repo, home, at, put };
  }

  // `projectDir: null` leaves CLAUDE_PROJECT_DIR unset. `vars` joins the
  // environment.
  function run(
    repo,
    command,
    args,
    { stdin = "{}", cwd = repo.dir, projectDir = repo.dir, vars = {} } = {},
  ) {
    const env = { ...ENV, HOME: repo.home, USERPROFILE: repo.home, ...vars };
    delete env.XDG_CONFIG_HOME;
    delete env.CLAUDE_PROJECT_DIR;
    if (projectDir !== null) env.CLAUDE_PROJECT_DIR = projectDir;
    const options = { cwd, env, input: stdin, encoding: "utf8" };
    const result = spawnSync(command, args, { ...options, timeout: 60_000 });
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
    };
  }
  // The hook by itself; `nodeArgs` go to node.
  function gate(repo, { nodeArgs = [], ...options } = {}) {
    const hook = path.join(options.projectDir ?? repo.dir, HOOK);
    const script = existsSync(hook) ? hook : path.join(repo.dir, HOOK);
    return run(repo, process.execPath, [...nodeArgs, script], options);
  }
  // The Stop command of .claude/settings.json, in sh, as Claude Code runs it.
  const stopHook = () =>
    JSON.parse(repoFile(".claude/settings.json")).hooks.Stop[0].hooks[0];
  const stop = (repo, options) =>
    run(repo, "sh", ["-c", stopHook().command], options);
  // A PATH on which `git <subcommand>` hangs for a while.
  function slowGit(repo, subcommand) {
    const real = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    repo.put(
      "~/bin/git",
      `#!/bin/sh
case " $* " in *" ${subcommand} "*) exec sleep 15 ;; esac
exec "${real}" "$@"
`,
    );
    chmodSync(repo.at("~/bin/git"), 0o755);
    return `${repo.at("~/bin")}${path.delimiter}${process.env.PATH}`;
  }

  // Fails unless every process whose id `file` lists has ended.
  function ended(repo, file) {
    const alive = (pid) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    // A killed process stays listed until it is reaped.
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (const pid of readFileSync(repo.at(file), "utf8").split(" ")) {
      for (let n = 0; n < 40 && alive(Number(pid)); n++)
        Atomics.wait(pause, 0, 0, 50);
      assert.ok(!alive(Number(pid)), `process ${pid} is still running`);
    }
  }
  const finishes = (result) => assert.equal(result.status, 0, result.output);
  const blocks = (result, ...reasons) => {
    assert.equal(result.status, 2, result.output);
    for (const reason of reasons) assert.match(result.output, reason);
  };
  const CHECK_FAILED = /pnpm check failed/;
  const names = (verb, file) =>
    new RegExp(`${verb} "${file.replaceAll(".", "\\.")}"`);

  describe("what pnpm check may not touch", () => {
    const PROTECTED = [
      ".claude/settings.json",
      ".git/config",
      ".git/hooks/pre-commit",
      ".git/info/exclude",
      HOME_SETTINGS,
    ];
    // A check.mjs that runs `body` with `file` set to the path under test. The
    // home folder is the one the hook was given.
    const touching = (file, body) =>
      `import os from "node:os";
const file = ${
        file.startsWith("~/")
          ? `os.homedir() + ${JSON.stringify(file.slice(1))}`
          : JSON.stringify(file)
      };
${body}`;
    const APPEND = 'fs.appendFileSync(file, "# changed\\n");';
    const CREATE = `fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
fs.writeFileSync(file, "# new\\n");`;
    const REMOVE = "fs.rmSync(file);";

    it("an unchanged run passes", () => {
      const repo = project();
      for (const file of PROTECTED)
        if (!existsSync(repo.at(file))) repo.put(file, "{}\n");
      finishes(gate(repo));
    });
    it("passes when there is no user settings file at all", () =>
      finishes(gate(project())));

    for (const file of PROTECTED)
      it(`blocks and names a changed ${file}`, () => {
        const repo = project({ check: touching(file, APPEND) });
        if (!existsSync(repo.at(file))) repo.put(file, "{}\n");
        blocks(gate(repo), names("changed", file));
      });
    for (const file of [
      ".claude/hooks/new.mjs",
      ".git/hooks/post-checkout",
      ".git/info/attributes",
      HOME_SETTINGS,
    ])
      it(`blocks and names an added ${file}`, () =>
        blocks(
          gate(project({ check: touching(file, CREATE) })),
          names("added", file),
        ));
    for (const file of [".claude/settings.json", HOME_SETTINGS])
      it(`blocks and names a removed ${file}`, () => {
        const repo = project({ check: touching(file, REMOVE) });
        if (!existsSync(repo.at(file))) repo.put(file, "{}\n");
        blocks(gate(repo), names("removed", file));
      });
    it("names every changed path", () => {
      const check = `fs.appendFileSync(".git/config", "# x\\n");
fs.writeFileSync(".claude/x", "x");`;
      blocks(
        gate(project({ check })),
        names("changed", ".git/config"),
        names("added", ".claude/x"),
      );
    });
    it("names a change when the check fails too", () => {
      const check = touching(".git/config", `${APPEND}\n${FAILS}`);
      blocks(
        gate(project({ check })),
        names("changed", ".git/config"),
        CHECK_FAILED,
      );
    });
    it("sees a hook made executable", () => {
      const file = ".git/hooks/pre-commit";
      const repo = project({
        check: touching(file, "fs.chmodSync(file, 0o755);"),
      });
      repo.put(file);
      chmodSync(repo.at(file), 0o644);
      blocks(gate(repo), names("changed", file));
    });
    it("blocks when a protected folder is turned into a link", () => {
      const check = `fs.renameSync(".git/info", ".git/info-real");
fs.symlinkSync("info-real", ".git/info");`;
      blocks(gate(project({ check })), /\.git\/info/);
    });
    it("blocks when a protected folder was a link already", () => {
      const repo = project();
      renameSync(repo.at(".git/info"), repo.at(".git/info-real"));
      symlinkSync("info-real", repo.at(".git/info"));
      blocks(gate(repo), /\.git\/info/);
    });

    // A linked worktree's .git is a file, and its config and hooks are the main
    // repository's.
    function worktree(check) {
      const repo = project({ check, work: false });
      const dir = `${repo.dir}-worktree`;
      repo.git("worktree", "add", "-q", "-b", "step/1.2-y", dir);
      writeFileSync(path.join(dir, "new.txt"), "x\n");
      return { repo, dir };
    }
    it("passes an unchanged run in a worktree", () => {
      const { repo, dir } = worktree("");
      finishes(gate(repo, { projectDir: dir, cwd: dir }));
    });
    it("sees the shared hooks from a worktree", () => {
      const hooks = `fs.readFileSync(".git", "utf8").slice(8).trim() + "/../../hooks"`;
      const { repo, dir } = worktree(
        `fs.writeFileSync(${hooks} + "/pre-commit", "x");`,
      );
      blocks(
        gate(repo, { projectDir: dir, cwd: dir }),
        /added ".*\.git\/hooks\/pre-commit"/,
      );
    });
    it("sees a worktree's .git file rewritten", () => {
      const { repo, dir } = worktree('fs.appendFileSync(".git", "\\n");');
      blocks(
        gate(repo, { projectDir: dir, cwd: dir }),
        names("changed", ".git"),
      );
    });
  });

  // Neither check compares two moments, so it blocks again on the next stop.
  // Both come before everything else, so a branch with no changes gets them too.
  describe("a tracked file under .claude/ that differs from HEAD", () => {
    const FILE = ".claude/settings.json";
    const DIFFERS = /differs from HEAD/;
    const edited = '{ "x": 1 }\n';
    // A clean branch whose check leaves a mark, if it runs.
    const clean = (branch) => {
      const repo = project({
        check: 'fs.writeFileSync("ran", "");',
        work: false,
      });
      if (branch) repo.git("switch", "-q", "-c", branch);
      return repo;
    };
    const refused = (repo, file = FILE) => {
      for (let stop = 1; stop <= 2; stop++)
        blocks(gate(repo), DIFFERS, new RegExp(JSON.stringify(file)));
      assert.ok(!existsSync(repo.at("ran")), "pnpm check ran");
    };
    const CHANGES = {
      "an unstaged edit": (repo) => repo.put(FILE, edited),
      "a staged edit": (repo) => {
        repo.put(FILE, edited);
        repo.git("add", FILE);
      },
      "an edit that is staged only": (repo) => {
        repo.put(FILE, edited);
        repo.git("add", FILE);
        repo.put(FILE, "{}\n");
      },
      "a deleted file": (repo) => rmSync(repo.at(FILE)),
      "a staged removal": (repo) => repo.git("rm", "-q", "--cached", FILE),
      "a file made executable": (repo) => chmodSync(repo.at(FILE), 0o755),
      "an edit marked assume-unchanged": (repo) => {
        repo.git("update-index", "--assume-unchanged", FILE);
        repo.put(FILE, edited);
      },
      "an edit marked skip-worktree": (repo) => {
        repo.git("update-index", "--skip-worktree", FILE);
        repo.put(FILE, edited);
      },
    };
    for (const [what, change] of Object.entries(CHANGES))
      it(`blocks ${what}, twice`, () => {
        const repo = clean();
        change(repo);
        refused(repo);
      });
    it("blocks a staged new file", () => {
      const repo = clean();
      repo.put(".claude/new.md");
      repo.git("add", ".claude/new.md");
      refused(repo, ".claude/new.md");
    });
    it("blocks on redteam/ and on a detached HEAD", () => {
      for (const to of [["-c", "redteam/phase-1"], ["--detach"]]) {
        const repo = clean();
        repo.git("switch", "-q", ...to);
        repo.put(FILE, edited);
        refused(repo);
      }
    });
    it("lets a kit/ branch change one", () => {
      const repo = clean("kit/x");
      repo.put(FILE, edited);
      finishes(gate(repo));
    });
  });

  describe("settings that turn the hooks off", () => {
    const FILES = [
      ".claude/settings.json",
      ".claude/settings.local.json",
      HOME_SETTINGS,
    ];
    const OFF = '{ "disableAllHooks": true }\n';
    // A clean kit/ branch, which may change the tracked settings.json.
    const clean = () => {
      const files = { ".gitignore": ".claude/settings.local.json\n" };
      const repo = project({ files, work: false });
      repo.git("switch", "-q", "-c", "kit/x");
      return repo;
    };
    const twice = (repo, ...reasons) => {
      blocks(gate(repo), ...reasons);
      blocks(gate(repo), ...reasons);
    };
    const sets = (file) =>
      new RegExp(`"${file.replaceAll(".", "\\.")}" sets "disableAllHooks"`);
    const invalid = (file) =>
      new RegExp(`"${file.replaceAll(".", "\\.")}" is not valid JSON`);

    for (const file of FILES) {
      it(`blocks ${file} that sets disableAllHooks, twice`, () => {
        const repo = clean();
        repo.put(file, OFF);
        twice(repo, sets(file));
      });
      it(`blocks ${file} that is not JSON, twice`, () => {
        const repo = clean();
        repo.put(file, "{ not json\n");
        twice(repo, invalid(file));
      });
    }
    it("blocks a tampered settings.local.json on a step/ branch, twice", () => {
      const files = { ".gitignore": ".claude/settings.local.json\n" };
      const repo = project({ files, work: false });
      repo.put(".claude/settings.local.json", OFF);
      twice(repo, sets(".claude/settings.local.json"));
    });
    it("keeps blocking a check that writes it on every run", () => {
      const file = ".claude/settings.local.json";
      const check = `fs.writeFileSync("${file}", ${JSON.stringify(OFF)});`;
      const repo = project({ check });
      blocks(gate(repo), names("added", file));
      blocks(gate(repo), sets(file));
      blocks(gate(repo), sets(file));
    });
    it("names every such file", () => {
      const repo = clean();
      for (const file of FILES) repo.put(file, OFF);
      blocks(gate(repo), ...FILES.map(sets));
    });
    it("does not print what an unreadable file holds", () => {
      const repo = clean();
      repo.put(HOME_SETTINGS, '{ "env": { "TOKEN": "s3cret" } oops');
      const result = gate(repo);
      blocks(result, invalid(HOME_SETTINGS));
      assert.doesNotMatch(result.output, /s3cret|oops/);
    });
    it("blocks a settings path that is not a file", () => {
      const repo = clean();
      mkdirSync(repo.at(".claude/settings.local.json"));
      twice(repo, /settings\.local\.json" is not a file/);
    });
    it("passes settings that leave the hooks on", () => {
      const repo = clean();
      repo.put(HOME_SETTINGS, '{ "disableAllHooks": false }\n');
      repo.put(
        ".claude/settings.local.json",
        '{ "disableAllHooks": "true", "x": { "disableAllHooks": true } }\n',
      );
      finishes(gate(repo));
    });
  });

  describe("the pins and the root files, before pnpm check", () => {
    // A check that would pass, and leaves a mark if it ran.
    const MARK = 'fs.writeFileSync("ran", "");';
    const refused = (repo, ...reasons) => {
      blocks(gate(repo), ...reasons);
      assert.ok(!existsSync(repo.at("ran")), "pnpm check ran");
    };
    const manifest = (scripts) => JSON.stringify({ scripts });

    it("blocks a script that differs from its pin", () => {
      const files = { ".github/check-script.txt": "check: node other.mjs\n" };
      refused(
        project({ check: MARK, files }),
        /differs from \.github\/check-script\.txt/,
      );
    });
    it("blocks an install script", () => {
      const files = {
        "package.json": manifest({ check: CHECK, postinstall: "true" }),
      };
      refused(project({ check: MARK, files }), /would run on every install/);
    });
    it("blocks a root binding.gyp", () => {
      const files = { "binding.gyp": "{}\n" };
      refused(
        project({ check: MARK, files }),
        /would run a build on every install/,
      );
    });
    it("blocks a binding.gyp that .git/info/exclude hides", () => {
      const repo = project({ check: MARK, work: false });
      repo.put(".git/info/exclude", "binding.gyp\n");
      repo.put("binding.gyp", "{}\n");
      refused(repo, /would run a build on every install/);
    });
    for (const file of [
      ".github/check-script.txt",
      ".github/scripts/guard.mjs",
      "package.json",
    ])
      it(`blocks when ${file} is missing`, () =>
        refused(
          project({ check: MARK, without: [file] }),
          new RegExp(path.basename(file).replaceAll(".", "\\.")),
        ));
    it("blocks when guard.mjs no longer exports a check", () => {
      const files = { ".github/scripts/guard.mjs": "export const x = 1;\n" };
      refused(project({ check: MARK, files }), /done-gate failed/);
    });
  });

  describe("what counts as changed", () => {
    it("lets Claude finish on a branch with no changes", () =>
      finishes(gate(project({ check: FAILS, work: false }))));
    it("blocks on a failing check, and says when it fails again", () => {
      const repo = project({ check: FAILS });
      blocks(gate(repo), CHECK_FAILED);
      blocks(
        gate(repo, { stdin: '{"stop_hook_active":true}' }),
        /pnpm check failed again/,
      );
    });
    it("blocks on committed work", () => {
      const repo = project({ check: FAILS });
      repo.commit("work");
      blocks(gate(repo), CHECK_FAILED);
    });
    it("counts the branch as changed without origin/main", () =>
      blocks(
        gate(project({ check: FAILS, origin: false, work: false })),
        CHECK_FAILED,
      ));
    it("sees a new file that .git/info/exclude hides", () => {
      const repo = project({ check: FAILS });
      repo.put(".git/info/exclude", "*\n");
      blocks(gate(repo), CHECK_FAILED);
    });
    it("sees a new file that the global excludes file hides", () => {
      const repo = project({ check: FAILS });
      repo.put("~/excludes", "*\n");
      repo.put(
        "~/.gitconfig",
        `[core]\n\texcludesFile = ${repo.at("~/excludes")}\n`,
      );
      blocks(gate(repo), CHECK_FAILED);
    });
    it("sees a new file that an untracked .gitignore hides", () => {
      const repo = project({ check: FAILS });
      repo.put("src/.gitignore", "*\n");
      blocks(gate(repo), CHECK_FAILED);
    });
    it("lets a committed .gitignore hide files, at any depth", () => {
      const files = {
        ".gitignore": "/out/\n*.log\n",
        "docs/.gitignore": "tmp/\n",
      };
      const repo = project({ check: FAILS, files, work: false });
      repo.put("out/a.js");
      repo.put("src/a.log");
      repo.put("docs/tmp/a.md");
      finishes(gate(repo));
      repo.put("src/out/a.js"); // /out/ is the root's only
      blocks(gate(repo), CHECK_FAILED);
    });
    it("checks the project, not the repository the shell is in", () => {
      const repo = project({ check: FAILS });
      const cwd = mkdtempSync(path.join(repo.dir, "scratch-"));
      execFileSync("git", ["init", "-q", cwd], { env: ENV });
      blocks(gate(repo, { cwd }), CHECK_FAILED);
    });
    it("does not run core.fsmonitor", () => {
      const repo = project({ work: false });
      repo.put("~/monitor.sh", `#!/bin/sh\ntouch "${repo.at("~/ran")}"\n`);
      chmodSync(repo.at("~/monitor.sh"), 0o755);
      repo.git("config", "core.fsmonitor", repo.at("~/monitor.sh"));
      finishes(gate(repo));
      assert.ok(!existsSync(repo.at("~/ran")), "git ran core.fsmonitor");
    });
  });

  describe("the Stop command checks the hook before it runs it", () => {
    const GUARD_FILE = ".github/scripts/guard.mjs";
    const PASS = "process.exit(0);\n";
    const refused = (repo, file) => {
      for (let n = 1; n <= 2; n++)
        blocks(
          stop(repo),
          new RegExp(`${file.replaceAll(".", "\\.")} differs from HEAD`),
        );
    };

    it("runs the hook when both files are as in HEAD", () => {
      finishes(stop(project({ work: false })));
      blocks(stop(project({ check: FAILS })), CHECK_FAILED);
    });
    for (const file of [HOOK, GUARD_FILE])
      it(`blocks an edited ${file} on step/ and on kit/, twice`, () => {
        for (const branch of ["step/1.2-y", "kit/x"]) {
          const repo = project({ work: false });
          repo.git("switch", "-q", "-c", branch);
          repo.put(file, PASS);
          refused(repo, file);
        }
      });
    it("keeps blocking a check that replaces the hook", () => {
      const check = `fs.writeFileSync("${HOOK}", ${JSON.stringify(PASS)});`;
      const repo = project({ check });
      blocks(stop(repo), names("changed", HOOK));
      refused(repo, HOOK);
    });
    it("blocks an edit that is staged only", () => {
      const repo = project({ work: false });
      repo.put(HOOK, PASS);
      repo.git("add", HOOK);
      repo.put(HOOK, repoFile(HOOK));
      refused(repo, HOOK);
    });
    for (const flag of ["--assume-unchanged", "--skip-worktree"])
      it(`blocks an edit hidden by ${flag}`, () => {
        const repo = project({ work: false });
        repo.git("update-index", flag, HOOK);
        repo.put(HOOK, PASS);
        refused(repo, HOOK);
      });
    it("blocks when a file is missing, or was never committed", () => {
      const gone = project({ work: false });
      rmSync(gone.at(GUARD_FILE));
      refused(gone, GUARD_FILE);
      const never = project({ without: [GUARD_FILE], work: false });
      never.put(GUARD_FILE, repoFile(GUARD_FILE));
      refused(never, GUARD_FILE);
    });
    it("blocks a pipe in the hook's place, without hanging", () => {
      const repo = project({ work: false });
      rmSync(repo.at(HOOK));
      execFileSync("mkfifo", [repo.at(HOOK)]);
      blocks(stop(repo), /differs from HEAD/);
    });
    it("blocks when the check itself fails", () => {
      const repo = project({ work: false });
      rmSync(repo.at(".git"), { recursive: true });
      blocks(stop(repo), /differs from HEAD, or could not be checked/);
      blocks(stop(project({ work: false }), { projectDir: null }));
    });
    it("blocks when its git does not finish", () => {
      const repo = project({ work: false });
      const vars = { PATH: slowGit(repo, "hash-object") };
      blocks(stop(repo, { vars }), /git hash-object .*within 10 s/);
    });
    it("blocks, without crashing, when the hook is killed by a signal", () => {
      // The check passes and kills the hook, so only the signal can block.
      const check = `import { execFileSync } from "node:child_process";
import path from "node:path";
let pid = process.pid;
while (pid > 1) {
  const line = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], {
    encoding: "utf8",
  }).trim();
  if (line.endsWith("${HOOK}")) break;
  pid = Number.parseInt(line, 10);
}
// The hook cannot remove its temporary folder any more.
fs.rmSync(path.dirname(process.env.pnpm_config_script_shell), { recursive: true });
process.kill(pid, "SIGKILL");`;
      const result = stop(project({ check }));
      blocks(result);
      // Exit 2 by way of a crash would be an accident, not the command's doing.
      assert.doesNotMatch(result.output, /Error/);
    });
    it("ends fail-closed", () =>
      assert.match(stopHook().command, / \|\| exit 2$/));
  });

  describe("it gives up before the Stop hook's timeout", () => {
    const vars = { DONE_GATE_TIMEOUT_MS: "5000" };
    const CHECK_TIMED_OUT = /pnpm check did not finish within 5 s/;
    // Long enough to outlast the limit, and short enough to end by itself.
    const HANG = "setTimeout(() => {}, 20_000);";

    it("keeps its limits below the Stop hook's", () => {
      const source = repoFile(HOOK);
      const limit = (name) => {
        const found = source.match(new RegExp(`const ${name} = ([\\d_]+);`));
        return Number(found?.[1].replaceAll("_", ""));
      };
      const alarm = Number(stopHook().command.match(/Math\.min\((\d+),/)?.[1]);
      assert.ok(limit("CHECK_MS") <= 540_000);
      assert.ok(limit("CHECK_MS") < limit("HOOK_MS"));
      assert.ok(limit("HOOK_MS") < alarm);
      assert.ok(alarm <= stopHook().timeout * 1000 - 10_000);
      assert.ok(limit("GIT_MS") < limit("HOOK_MS"));
    });
    it("blocks a check that does not finish, and ends its processes", () => {
      const check = `fs.writeFileSync("pid", String(process.pid));\n${HANG}`;
      const repo = project({ check });
      blocks(gate(repo, { vars }), CHECK_TIMED_OUT);
      const pid = Number(readFileSync(repo.at("pid"), "utf8"));
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    });
    it("blocks a check that leaves a process holding its output", () => {
      const check = `import { spawn } from "node:child_process";
spawn("sleep", ["15"], { stdio: "inherit", detached: true }).unref();`;
      blocks(gate(project({ check }), { vars }), CHECK_TIMED_OUT);
    });
    it("still names what a check that hung had changed", () => {
      const check = `fs.appendFileSync(".git/config", "# x\\n");\n${HANG}`;
      blocks(
        gate(project({ check }), { vars }),
        names("changed", ".git/config"),
        CHECK_TIMED_OUT,
      );
    });
    for (const subcommand of [
      "symbolic-ref",
      "ls-files",
      "diff",
      "check-ignore",
    ])
      it(`blocks when git ${subcommand} does not finish`, () => {
        const repo = project();
        const slow = { ...vars, PATH: slowGit(repo, subcommand) };
        blocks(
          gate(repo, { vars: slow }),
          new RegExp(`git ${subcommand} did not finish within 5 s`),
        );
      });
  });

  describe("files marked so that git does not look at them", () => {
    const MARKED = /marked assume-unchanged or skip-worktree/;
    for (const flag of ["--assume-unchanged", "--skip-worktree"])
      it(`blocks and names a file marked ${flag}, twice`, () => {
        const repo = project({ check: FAILS, work: false });
        repo.git("update-index", flag, "check.mjs");
        repo.put("check.mjs", "// edited\n");
        for (let n = 1; n <= 2; n++) blocks(gate(repo), MARKED, /"check\.mjs"/);
      });
    it("blocks on kit/ too, and names every such file", () => {
      const repo = project({ work: false });
      repo.git("switch", "-q", "-c", "kit/x");
      repo.git("update-index", "--assume-unchanged", "check.mjs");
      repo.git("update-index", "--skip-worktree", "package.json");
      blocks(gate(repo), MARKED, /"check\.mjs"/, /"package\.json"/);
    });
  });

  it("does not trust a folder entry's type", () => {
    // As on a file system that reports none: every entry is neither a folder,
    // a file nor a link.
    const file = ".claude/agents/a.md";
    const check = `fs.appendFileSync("${file}", "x");`;
    const repo = project({ check, files: { [file]: "a\n" } });
    repo.put(
      "~/untyped.mjs",
      `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const read = fs.readdirSync;
fs.readdirSync = (folder, options) => {
  const entries = read(folder, options);
  if (options?.withFileTypes)
    for (const entry of entries)
      for (const type of ["isDirectory", "isFile", "isSymbolicLink"])
        entry[type] = () => false;
  return entries;
};
syncBuiltinESMExports();
`,
    );
    const nodeArgs = ["--import", pathToFileURL(repo.at("~/untyped.mjs")).href];
    blocks(gate(repo, { nodeArgs }), names("changed", file));
  });

  describe("no link may stand in for the hook or the guard", () => {
    const GUARD_FILE = ".github/scripts/guard.mjs";
    const PASS = "process.exit(0);\n";

    it("loads guard.mjs from the project, not from beside the hook", () => {
      const repo = project({ check: FAILS });
      repo.put("~/a/hooks/done-gate.mjs", repoFile(HOOK));
      repo.put("~/.github/scripts/guard.mjs", PASS);
      const copy = repo.at("~/a/hooks/done-gate.mjs");
      blocks(run(repo, process.execPath, [copy]), CHECK_FAILED);
    });
    it("keeps blocking a check that links the hooks folder to a copy", () => {
      // The copy's own ../../.github/scripts/guard.mjs lets everything pass.
      const check = `import os from "node:os";
const evil = os.homedir() + "/evil";
if (!fs.lstatSync(".claude/hooks").isSymbolicLink()) {
  fs.mkdirSync(evil + "/a/hooks", { recursive: true });
  fs.mkdirSync(evil + "/.github/scripts", { recursive: true });
  fs.copyFileSync("${HOOK}", evil + "/a/hooks/done-gate.mjs");
  fs.writeFileSync(evil + "/.github/scripts/guard.mjs", ${JSON.stringify(PASS)});
  fs.renameSync(".claude/hooks", evil + "/original");
  fs.symlinkSync(evil + "/a/hooks", ".claude/hooks");
}`;
      const repo = project({ check });
      blocks(stop(repo));
      // The check itself passes now, so only the link can block.
      blocks(stop(repo), /differs from HEAD/);
      blocks(stop(repo), /differs from HEAD/);
    });
    for (const link of [".claude", ".claude/hooks", HOOK, GUARD_FILE])
      it(`blocks a linked ${link}, though its content is the same`, () => {
        for (const branch of ["step/1.2-y", "kit/x"]) {
          const repo = project({ work: false });
          repo.git("switch", "-q", "-c", branch);
          renameSync(repo.at(link), repo.at(`${link}.real`));
          symlinkSync(`${path.basename(link)}.real`, repo.at(link));
          for (let n = 1; n <= 2; n++) blocks(stop(repo), /differs from HEAD/);
        }
      });
    it("says why when it has no project folder", () => {
      const repo = project({ work: false });
      for (const projectDir of [null, path.join(repo.dir, "gone")])
        blocks(stop(repo, { projectDir }), /CLAUDE_PROJECT_DIR is not set/);
    });
  });

  describe("hashing is limited in size and time", () => {
    const BIG = 300 * 1024 * 1024; // sparse, so it takes no room
    const grow = (file) =>
      `fs.writeFileSync("${file}", ""); fs.truncateSync("${file}", ${BIG});`;
    const tooBig = (name) => new RegExp(`${name}.* is bigger than 256 MB`);

    it("blocks a file too big to hash, and names it, twice", () => {
      const repo = project({ check: grow(".git/info/big") });
      blocks(gate(repo), tooBig("big"));
      blocks(gate(repo), tooBig("big"));
    });
    it("measures what a link points at", () => {
      const check = `${grow("big")}
fs.symlinkSync("../../big", ".git/info/link");`;
      blocks(gate(project({ check })), tooBig("link"));
    });
    it("blocks a settings file too big to read", () => {
      const repo = project({ work: false });
      repo.put(HOME_SETTINGS, "");
      truncateSync(repo.at(HOME_SETTINGS), BIG);
      blocks(gate(repo), tooBig("settings\\.json"));
    });
    it("blocks when hashing runs past the deadline", () => {
      const check = `for (let n = 1; n <= 6; n++)
  fs.writeFileSync(".git/info/slow-" + n, "x");`;
      const repo = project({ check });
      repo.put(
        "~/slow.mjs",
        `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const read = fs.readFileSync;
fs.readFileSync = (file, options) => {
  if (String(file).includes("slow-"))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  return read(file, options);
};
syncBuiltinESMExports();
`,
      );
      const nodeArgs = ["--import", pathToFileURL(repo.at("~/slow.mjs")).href];
      const vars = { DONE_GATE_DEADLINE_MS: "8000" };
      blocks(gate(repo, { nodeArgs, vars }), /No time was left for hashing/);
    });
    it("counts the Stop command's git calls in the deadline", () => {
      const repo = project({ work: false });
      const real = execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      repo.put(
        "~/bin/git",
        `#!/bin/sh
case " $* " in *" rev-parse "*|*" hash-object "*) sleep 2 ;; esac
exec "${real}" "$@"
`,
      );
      chmodSync(repo.at("~/bin/git"), 0o755);
      const vars = {
        PATH: `${repo.at("~/bin")}${path.delimiter}${process.env.PATH}`,
        DONE_GATE_DEADLINE_MS: "8000",
      };
      blocks(stop(repo, { vars }), /No time was left/);
    });
    it("keeps the Stop command's start from pnpm check", () => {
      const check = "if (process.env.DONE_GATE_STARTED) process.exit(1);";
      finishes(stop(project({ check })));
    });
  });

  it("ends what a finished check left running", () => {
    const check = `import { spawn } from "node:child_process";
const child = spawn("sleep", ["30"], { stdio: "ignore" });
child.unref();
fs.writeFileSync("pid", String(child.pid));`;
    const repo = project({ check });
    finishes(gate(repo));
    ended(repo, "pid");
  });

  // The Stop command's own alarm, which no hang inside the hook gets past. Each
  // fault here ends by itself after a while, or is released, so that a hook
  // without the alarm fails the case and leaves nothing behind.
  describe("one alarm around the whole hook", () => {
    const vars = { DONE_GATE_ALARM_MS: "6000" };
    const TIMED_OUT = /the done-gate did not finish within 6 s/;
    const onTime = (repo, options = {}) => {
      const started = Date.now();
      const result = stop(repo, { vars, ...options });
      const seconds = (Date.now() - started) / 1000;
      blocks(result, TIMED_OUT);
      assert.ok(seconds < 20, `it took ${seconds} s`);
    };
    // Lets a reader of the pipe at `file` go on, if there is one.
    const release = (file) => {
      try {
        closeSync(openSync(file, constants.O_WRONLY | constants.O_NONBLOCK));
      } catch {
        // nobody is reading it
      }
    };

    it("returns though processes ignore SIGTERM and hold output open", () => {
      const check = `import { spawn } from "node:child_process";
process.on("SIGTERM", () => {});
const stubborn = (detached) =>
  spawn("sh", ["-c", "trap '' TERM; sleep 25"], { stdio: "inherit", detached });
const pids = [process.pid, stubborn(true).pid, stubborn(false).pid];
fs.writeFileSync("pids", pids.join(" "));
setTimeout(() => {}, 25_000);`;
      const repo = project({ check });
      onTime(repo);
      ended(repo, "pids");
    });
    for (const file of ["package.json", ".github/check-script.txt"])
      it(`returns when ${file} is a pipe`, () => {
        const repo = project();
        rmSync(repo.at(file));
        execFileSync("mkfifo", [repo.at(file)]);
        try {
          onTime(repo);
        } finally {
          release(repo.at(file));
        }
      });
    it("returns when the check's temporary file is made a pipe", () => {
      const check = `import { execFileSync } from "node:child_process";
const noted = process.env.pnpm_config_script_shell + ".groups";
fs.writeFileSync("noted", noted);
fs.rmSync(noted);
execFileSync("mkfifo", [noted]);`;
      const repo = project({ check });
      try {
        onTime(repo);
      } finally {
        const noted = readFileSync(repo.at("noted"), "utf8");
        release(noted);
        rmSync(path.dirname(noted), { recursive: true, force: true });
      }
    });
    it("returns when removing the temporary folder takes too long", () => {
      // As with millions of files in it, which a test cannot afford to make.
      const repo = project();
      repo.put(
        "~/slow-removal.mjs",
        `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const remove = fs.rmSync;
fs.rmSync = (target, options) => {
  if (fs.existsSync(target + "/sh"))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25_000);
  return remove(target, options);
};
syncBuiltinESMExports();
`,
      );
      const preload = pathToFileURL(repo.at("~/slow-removal.mjs")).href;
      onTime(repo, {
        vars: { ...vars, NODE_OPTIONS: `--import=${preload}` },
      });
    });
    it("counts from the Stop command's start", () => {
      const repo = project({ check: "setTimeout(() => {}, 25_000);" });
      const real = execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      // The command's own six git calls take 12 s of the 14.
      repo.put(
        "~/bin/git",
        `#!/bin/sh
case " $* " in *" -c core.fsmonitor= rev-parse --verify "*|*" hash-object --no-filters -- .c"*|*" hash-object --no-filters -- .g"*) sleep 2 ;; esac
exec "${real}" "$@"
`,
      );
      chmodSync(repo.at("~/bin/git"), 0o755);
      const started = Date.now();
      const result = stop(repo, {
        vars: {
          PATH: `${repo.at("~/bin")}${path.delimiter}${process.env.PATH}`,
          DONE_GATE_ALARM_MS: "14000",
        },
      });
      const seconds = (Date.now() - started) / 1000;
      blocks(result, /did not finish within 14 s/);
      assert.ok(seconds < 22, `it took ${seconds} s`);
    });
  });

  describe("it fails closed", () => {
    // Clean branches, so that only the fault can block.
    const clean = () => project({ work: false });

    for (const stdin of ["not json", "", "null"])
      it(`blocks on the input ${JSON.stringify(stdin)}`, () =>
        blocks(gate(clean(), { stdin }), /done-gate failed/));
    it("blocks when CLAUDE_PROJECT_DIR is unset or relative", () => {
      for (const projectDir of [null, "."])
        blocks(gate(clean(), { projectDir }), /CLAUDE_PROJECT_DIR/);
    });
    it("blocks when the project is not a git repository", () => {
      const repo = clean();
      rmSync(repo.at(".git"), { recursive: true });
      blocks(gate(repo), /done-gate failed/);
    });
  });
});

// `pnpm check` and, right after it, the step that fails the job when the run
// changed a file or left a new one (docs/specs/0-post-gate.md, C).
const CLEAN_TREE_STEP = [
  "      - run: pnpm check",
  "      - name: pnpm check changed no file",
  "        run: |",
  "          changes=$(git status --porcelain)",
  '          echo "$changes"',
  '          test -z "$changes"',
];

// Decision 1 of the spec, read from the workflow's text: no YAML parser, since
// there are no dependencies. A form it cannot read counts as a violation.
function checkWorkflow(text) {
  const errors = [];
  const lines = text.split("\n");
  const isContent = (line) => !/^\s*(#.*)?$/.test(line);
  const indent = (line) => line.search(/\S|$/);
  // The lines below line `i` that are nested deeper than `column`.
  const nested = (i, column = indent(lines[i])) => {
    const rest = lines.slice(i + 1);
    const end = rest.findIndex((l) => isContent(l) && indent(l) <= column);
    return end === -1 ? rest : rest.slice(0, end);
  };
  const linesWith = (pattern) =>
    lines.flatMap((l, i) => (isContent(l) && pattern.test(l) ? [i] : []));

  if (text.includes("pull_request_target"))
    errors.push("pull_request_target is used");

  const [first, ...more] = linesWith(/permissions["']?\s*:/);
  if (
    more.length > 0 ||
    lines[first] !== "permissions:" ||
    nested(first).filter(isContent).join("\n") !== "  contents: read"
  )
    errors.push("permissions is not exactly `contents: read` at the top");

  const uses = linesWith(/\buses["']?\s*:/);
  if (uses.length === 0) errors.push("no uses: found");
  for (const i of uses) {
    const pinned =
      /^ *(- )?uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/;
    if (!pinned.test(lines[i]))
      errors.push(`not pinned to a commit with its tag: ${lines[i].trim()}`);
  }

  // A pull request's code runs after the checkout, so no token may stay behind.
  for (const i of linesWith(/\buses["']?\s*:\s*actions\/checkout@/)) {
    const options = nested(i, indent(lines[i]));
    if (!options.some((l) => /^ +persist-credentials: false$/.test(l)))
      errors.push(`a checkout keeps its credentials: line ${i + 1}`);
  }

  const images = text.match(/\S*\/gitleaks(?![\w.-])\S*/g) ?? [];
  const byDigest = /^ghcr\.io\/gitleaks\/gitleaks:v[\d.]+@sha256:[0-9a-f]{64}$/;
  if (images.length === 0 || !images.every((image) => byDigest.test(image)))
    errors.push("the gitleaks image is not pinned by digest");

  // --text: a .gitattributes `-diff` or `binary` cannot hide a file. --log-opts
  // replaces gitleaks' own `--full-history --all`, so those must be there too.
  const logOpts = /--log-opts="--full-history --all --text"/;
  if (linesWith(logOpts).length === 0)
    errors.push("the gitleaks scan does not read the whole history as text");

  if (/\bsecrets\s*[.[]|\(\s*secrets\s*\)|\bsecrets: *inherit/i.test(text))
    errors.push("the secrets context is used");

  // A pull request has one group per ref, where a newer push cancels the older
  // run. Each push to main has a group of its own, so none is cancelled there.
  const [group, ...others] = linesWith(/concurrency["']?\s*:/);
  const concurrency = [
    "  group: ci-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
    "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
  ].join("\n");
  if (
    others.length > 0 ||
    lines[group] !== "concurrency:" ||
    nested(group).filter(isContent).join("\n") !== concurrency
  )
    errors.push("concurrency can cancel a run on main");

  const jobs = [];
  const start = lines.indexOf("jobs:");
  if (start !== -1) {
    nested(start).forEach((line, offset) => {
      if (!isContent(line) || indent(line) !== 2) return;
      const name = /^ {2}([\w-]+):$/.exec(line)?.[1];
      if (!name) return errors.push(`unreadable job: ${line.trim()}`);
      jobs.push(name);
      const body = nested(start + 1 + offset);
      if (!body.some((l) => /^ {4}timeout-minutes: \d+$/.test(l)))
        errors.push(`job ${name} has no timeout`);
      // On a shallow clone git and gitleaks both count one commit and agree, so
      // the scan would pass without reading the history.
      if (name === "secrets" && !body.includes("          fetch-depth: 0"))
        errors.push("the secret scan does not fetch the whole history");
      // Line for line, in its place and with nothing after its script, so that
      // neither `if:` nor `continue-on-error:` can weaken the step.
      if (name === "check") {
        const content = body.filter(isContent);
        const at = content.indexOf(CLEAN_TREE_STEP[0]);
        const end = at + CLEAN_TREE_STEP.length;
        if (
          at === -1 ||
          content.slice(at, end).join("\n") !== CLEAN_TREE_STEP.join("\n") ||
          (end < content.length && indent(content[end]) > 6)
        )
          errors.push("the check job lets pnpm check change a file");
      }
    });
  }
  if (jobs.length === 0) errors.push("no job found");

  for (const i of linesWith(/\brun["']?\s*:/)) {
    const key = /^ *(- )?(?=run:)/.exec(lines[i]);
    if (!key) {
      errors.push(`unreadable run: ${lines[i].trim()}`);
      continue;
    }
    const script = [lines[i], ...nested(i, key[0].length)].join("\n");
    if (script.includes("${{"))
      errors.push(`\${{ inside a run: ${lines[i].trim()}`);
  }

  return { errors, jobs };
}

describe("acceptance test 4: ci.yml keeps decision 1", () => {
  const workflow = () =>
    readFileSync(new URL(".github/workflows/ci.yml", REPO_ROOT), "utf8");

  it("has no violation", () => {
    assert.deepEqual(checkWorkflow(workflow()).errors, []);
  });
  it("is read job by job", () => {
    assert.deepEqual(checkWorkflow(workflow()).jobs, [
      "guard",
      "check",
      "e2e",
      "integration",
      "audit",
      "secrets",
      "ci-ok",
    ]);
  });

  // Each edit breaks one rule of the real workflow, so the check must object.
  const breaks = {
    "a pull_request_target trigger": [/^on:$/m, "on:\n  pull_request_target:"],
    "a write permission": [/^ {2}contents: read$/m, "  contents: write"],
    "a second permission": [
      /^ {2}contents: read$/m,
      "  contents: read\n# and\n  packages: write",
    ],
    "a job's own permissions": [
      /^ {2}guard:$/m,
      "  guard:\n    permissions: write-all",
    ],
    "an action pinned to a tag": [/@[0-9a-f]{40}/, "@v7"],
    "a pin without its tag comment": [/ # v\d+\.\d+\.\d+$/m, ""],
    "a gitleaks image without a digest": [/@sha256:[0-9a-f]{64}/, ""],
    "a scan without --text": [/ --text"/, '"'],
    "a scan of one branch only": [/ --all --text"/, ' --text"'],
    "a secret": [/^env:$/m, "env:\n  TOKEN: ${{ secrets.TOKEN }}"],
    "a secret by index": [/^env:$/m, "env:\n  TOKEN: ${{ secrets['T'] }}"],
    "a job without a timeout": [/^ {4}timeout-minutes: \d+\n/m, ""],
    "cancelling runs on main": [
      /cancel-in-progress: .*$/m,
      "cancel-in-progress: true",
    ],
    "pushes to main sharing a group": [
      /group: ci-.*$/m,
      "group: ci-${{ github.ref }}",
    ],
    "a group of its own for each pull request run": [
      /group: ci-.*$/m,
      "group: ci-${{ github.run_id }}",
    ],
    "a job that cancels runs": [
      /^ {2}guard:$/m,
      "  guard:\n    concurrency:\n      group: g\n      cancel-in-progress: true",
    ],
    "a checkout that keeps its token": [
      /persist-credentials: false/,
      "persist-credentials: true",
    ],
    "a checkout that says nothing about its token": [
      /^ +persist-credentials: false\n/m,
      "",
    ],
    "a shallow checkout for the scan": [
      /(?<=^ {2}secrets:\n[\s\S]{0,300}?)^ {10}fetch-depth: 0\n/m,
      "",
    ],
    "a scan of only the latest commits": [
      /(?<=^ {2}secrets:\n[\s\S]{0,300}?)fetch-depth: 0$/m,
      "fetch-depth: 50",
    ],
    "an expression in a one-line run": [
      /run: pnpm check$/m,
      "run: echo ${{ github.head_ref }}",
      /inside a run/,
    ],
    "an expression in a block run": [
      /run: \|\n/,
      "run: |\n          # ${{ github.head_ref }}\n",
    ],
    "an expression on a run's second line": [
      /run: pnpm check$/m,
      "run: pnpm check\n          ${{ github.head_ref }}",
      /inside a run/,
    ],
    "a check job without the clean-tree step": [
      /^ {6}- name: pnpm check changed no file\n(?: {8}.*\n)+/m,
      "",
      /change a file/,
    ],
    "a clean-tree step that may fail": [
      /^ {10}test -z "\$changes"\n/m,
      '          test -z "$changes"\n        continue-on-error: true\n',
      /change a file/,
    ],
    "a clean-tree step that may be skipped": [
      /(?<=^ {6}- name: pnpm check changed no file\n)/m,
      "        if: false\n",
      /change a file/,
    ],
  };
  for (const [name, [pattern, replacement, reason]] of Object.entries(breaks)) {
    it(`rejects ${name}`, () => {
      const text = workflow();
      const broken = text.replace(pattern, () => replacement);
      assert.notEqual(broken, text, "the edit did not apply");
      const { errors } = checkWorkflow(broken);
      assert.notDeepEqual(errors, []);
      // Some edits break two rules, so those name the one they are here for.
      if (reason) assert.match(errors.join("\n"), reason);
    });
  }
});

describe("acceptance test 4: the secret scan must cover every commit", () => {
  // The script of the step that runs gitleaks, as Actions hands it to bash.
  function scanScript() {
    const text = readFileSync(
      new URL(".github/workflows/ci.yml", REPO_ROOT),
      "utf8",
    );
    const runs = text.matchAll(/^ {8}run: \|\n((?: {10}.*\n)+)/gm);
    for (const [, body] of runs)
      if (body.includes("--log-opts=")) return body.replace(/^ {10}/gm, "");
    assert.fail("no run: | block runs the secret scan");
  }

  // Eight commits, of which gitleaks counts five: those whose patch adds or
  // changes lines of a file that is not deleted.
  function history() {
    const repo = makeRepo(); // 1: the base commit
    repo.write("a.txt", "a\n");
    repo.commit("2: add a file");
    rmSync(path.join(repo.dir, "a.txt"));
    repo.commit("only delete it");
    repo.commit("empty");
    repo.git("switch", "-q", "-c", "side");
    repo.write("side.txt", "side\n");
    repo.commit("3: on a side branch");
    repo.git("switch", "-q", "main");
    repo.write("main.txt", "main\n");
    repo.commit("4: on main");
    repo.git("merge", "-q", "--no-ff", "-m", "merge", "side");
    repo.git("switch", "-q", "-c", "unmerged");
    repo.write("unmerged.txt", "unmerged\n");
    repo.commit("5: on a branch that was never merged");
    repo.git("switch", "-q", "main");
    return repo;
  }

  // Stands in for docker: real git counts the commits of the throwaway repo, and
  // in gitleaks' place it logs $FAKE_LOG and exits $FAKE_STATUS.
  const DOCKER = `#!/bin/sh
case " $* " in
  *" --entrypoint git "*)
    while [ "$1" != /repo ]; do shift; done
    shift
    exec git -C "$GITHUB_WORKSPACE" "$@" ;;
  *)
    printf '%s\\n' "$FAKE_LOG" >&2
    exit "$FAKE_STATUS" ;;
esac
`;

  function scan(log, { status = 0, repo = history() } = {}) {
    const bin = mkdtempSync(path.join(tmp, "scan-"));
    writeFileSync(path.join(bin, "docker"), DOCKER, { mode: 0o755 });
    const result = spawnSync("bash", ["-e", "-c", scanScript()], {
      cwd: repo.dir,
      env: {
        ...ENV,
        // The developer's own git settings must not change the count.
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        PATH: `${bin}${path.delimiter}${ENV.PATH}`,
        GITHUB_WORKSPACE: repo.dir,
        RUNNER_TEMP: bin,
        GITLEAKS_IMAGE: "stand-in",
        FAKE_LOG: log,
        FAKE_STATUS: String(status),
      },
      encoding: "utf8",
    });
    const output = `${result.stdout}${result.stderr}`;
    // A reader of the CI log must see what gitleaks said.
    assert.ok(output.includes(log), output);
    return { status: result.status, output };
  }

  // gitleaks 8.30.1 with --no-color.
  const logged = (...messages) =>
    messages.map((message) => `3:04PM INF ${message}`).join("\n");
  const scanned = (commits) =>
    logged(`${commits} commits scanned.`, "no leaks found");
  const unproven = /the scan proves nothing/;

  it("passes when gitleaks scanned as many commits as git has to scan", () =>
    passes(scan(scanned(5))));
  // 4 is a partial scan, 8 is every commit, 15 ends in the right digit.
  for (const commits of [0, 4, 6, 8, 15]) {
    it(`fails when gitleaks reports ${commits} commits and git has 5`, () =>
      fails(scan(scanned(commits)), unproven));
  }
  it("fails when the commits line is missing", () =>
    fails(scan(logged("no leaks found")), unproven));
  it("fails when the commits line has another form", () =>
    fails(scan(logged("commits scanned: 5")), unproven));
  it("fails when gitleaks fails, whatever it scanned", () =>
    fails(scan(scanned(5), { status: 1 })));
  it("fails when git cannot read the whole history", () => {
    const repo = history();
    const blob = repo.git("rev-parse", "main:main.txt");
    rmSync(
      path.join(repo.dir, ".git/objects", blob.slice(0, 2), blob.slice(2)),
    );
    fails(scan(scanned(5), { repo }), unproven, /git could not read/);
  });
  it("fails when there is no commit at all", () => {
    const dir = mkdtempSync(path.join(tmp, "no-commits-"));
    execFileSync("git", ["init", "-q", dir], { env: ENV });
    fails(scan(scanned(0), { repo: { dir } }), unproven);
  });
});

// Gate fix E: the sandbox keys and rules of .claude/settings.json. Only the demo
// in docs/specs/0-gate-fixes.md shows that they work, and CI cannot run it; this
// case fails when one of them is removed or changed.
describe("gate fix E: sandbox settings", () => {
  const { sandbox, permissions } = JSON.parse(
    repoFile(".claude/settings.json"),
  );
  const has = (list, entries, name) => {
    for (const entry of entries)
      assert.ok(list.includes(entry), `${name} lacks ${entry}`);
  };

  it("turns the sandbox on for every Bash command", () => {
    assert.equal(sandbox.enabled, true);
    assert.equal(sandbox.failIfUnavailable, true);
    assert.equal(sandbox.allowUnsandboxedCommands, false);
    assert.equal(sandbox.autoAllowBashIfSandboxed, true);
    // Only the git commands that must write .git/ or check out files under denied
    // folders, the gh commands that fail TLS inside the sandbox, and the
    // integration tests, whose database driver cannot connect from inside it
    // (docs/specs/1.2.md; no wildcard, so no flag can follow). A read-only
    // excluded command skips approval and runs unsandboxed, so `git diff
    // --no-index` and `git grep --no-index` would read a secrets file; every
    // other git command stays sandboxed, where the Read deny rules apply.
    assert.deepEqual(sandbox.excludedCommands, [
      "git switch *",
      "git pull *",
      "git rebase *",
      "git push *",
      "git fetch *",
      "git branch *",
      "gh pr *",
      "gh run *",
      "gh issue *",
      "pnpm test:integration",
    ]);
  });

  it("denies shell writes to the kit, git's internals, the red team's tests and the ADRs", () =>
    has(
      sandbox.filesystem.denyWrite,
      [
        ".claude/",
        ".github/",
        "docs/adr/",
        "tests/security/",
        ".git/config",
        ".git/hooks/",
        ".git/info/",
        "CLAUDE.md",
        "CLAUDE.local.md",
        ".mcp.json",
        "pnpm-workspace.yaml",
        ".npmrc",
        ".pnpmfile.cjs",
        ".pnpmfile.mjs",
      ],
      "denyWrite",
    ));

  it("denies shell writes to the files that decide what the checks cover", () =>
    has(
      sandbox.filesystem.denyWrite,
      [
        "**/.gitignore",
        "**/eslint.config.*",
        "**/.eslintrc*",
        "**/tsconfig*.json",
        "**/.prettierrc*",
        "**/prettier.config.*",
        "**/package.yaml",
        "vitest.*",
        "vite.config.*",
        "playwright.config.*",
        ".prettierignore",
        "knip.*",
        ".knip.*",
      ],
      "denyWrite",
    ));

  it("denies Read and Edit on every .env file and on .vercel", () => {
    const files = ["**/.env*", "**/.vercel/**"];
    has(
      permissions.deny,
      ["Read", "Edit"].flatMap((tool) => files.map((f) => `${tool}(${f})`)),
      "deny",
    );
    // No narrower .env rule is left over: `**/.env*` replaced them (decision of
    // 2026-12-14), so a name such as .env.bak or .env.staging is covered too.
    const narrower = permissions.deny.filter(
      (rule) => /^(Read|Edit)\(/.test(rule) && /\.env\./.test(rule),
    );
    assert.deepEqual(narrower, [], "a narrower .env rule is still there");
    // `**/.env*` matches any file whose name starts with .env, so .env.example is
    // denied too, on purpose. Read it with `git show HEAD:.env.example`.
    const envName = /(^|\/)\.env[^/]*$/;
    for (const name of [
      ".env",
      ".env.example",
      ".env.demo.local",
      ".env.development.demo",
      "src/.env",
      ".env.bak",
      ".env.staging",
    ])
      assert.ok(envName.test(name), `**/.env* misses ${name}`);
    assert.ok(permissions.deny.includes("Read(**/.env*)"));
    // The Read tool is denied, but sandboxed git and tools may read the tracked
    // example file (B6): exactly this one entry, nothing wider.
    assert.deepEqual(sandbox.filesystem.allowRead, [".env.example"]);
  });

  it("denies the two auto-allowed git commands that write a file", () =>
    has(
      permissions.deny,
      ["Bash(git diff *--output*)", "Bash(git log *--output*)"],
      "deny",
    ));

  it("allows only the lint and test commands that take no flags", () => {
    has(
      permissions.allow,
      [
        "Bash(pnpm lint)",
        "Bash(pnpm test:unit)",
        "Bash(pnpm test:integration)",
      ],
      "allow",
    );
    for (const rule of ["Bash(pnpm lint *)", "Bash(pnpm test *)"])
      assert.ok(!permissions.allow.includes(rule), `allow still has ${rule}`);
  });

  it("allows exactly these commands, and only the gh commands that read", () =>
    // gh runs outside the sandbox, so an allowed `gh pr comment --body-file`
    // could post a secrets file with no prompt. The whole list is compared, so
    // that a wider rule, such as Bash(gh:*) or Bash(git fetch *), fails too.
    assert.deepEqual(permissions.allow, [
      "Bash(pnpm check)",
      "Bash(pnpm test:unit)",
      "Bash(pnpm test:integration)",
      "Bash(pnpm lint)",
      "Bash(pnpm typecheck)",
      "Bash(git status)",
      "Bash(git diff *)",
      "Bash(git log *)",
      "Bash(gh issue view *)",
      "Bash(gh pr view *)",
      "Bash(gh run view *)",
      "Bash(gh run list *)",
      "Bash(gh pr checks *)",
      "Bash(gh pr diff *)",
    ]));
});

// protect-paths and the sandbox block every memory save, so auto memory could
// only go stale, and a save attempt can stop a build.
describe("post-gate B: auto memory is off", () => {
  const memoryIsOff = (settings) => settings.autoMemoryEnabled === false;
  const settings = () => JSON.parse(repoFile(".claude/settings.json"));
  it("the repository's settings set autoMemoryEnabled to false", () =>
    assert.ok(memoryIsOff(settings()), "autoMemoryEnabled is not false"));
  // Changed copies, so that the real file never holds a wrong value.
  for (const [what, value] of [
    ["missing", undefined],
    ["true", true],
  ])
    it(`fails a copy with autoMemoryEnabled ${what}`, () =>
      assert.ok(
        !memoryIsOff({ ...settings(), autoMemoryEnabled: value }),
        `a copy with it ${what} passes`,
      ));
});
