# Agent kit

Files Claude Code creates in Phase 0, and the prompts you paste at each step.

## CLAUDE.md

Claude Code reads this file at the start of every session, so it stays short and holds only rules that apply to every step. Step 0.4 creates it at the repo root.

```markdown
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
```

## Settings and hooks

Permissions say what Claude Code may do; hooks enforce the rules that must never depend on the model remembering them. Step 0.4 creates these three files on a `kit/` branch. Step 0.4 also adds a minimal `check` script (typecheck and lint) so the done-gate works before step 0.5 extends it.

**`.claude/settings.json`**

```json
{
  "autoMemoryEnabled": false,
  "permissions": {
    "deny": [
      "Read(**/.env*)",
      "Read(**/.vercel/**)",
      "Edit(**/.env*)",
      "Edit(**/.vercel/**)",
      "Bash(cat .env*)",
      "Bash(git diff *--output*)",
      "Bash(git log *--output*)",
      "Bash(git push --force *)",
      "Bash(git push -f *)",
      "Bash(rm -rf *)",
      "Bash(git reset --hard *)",
      "Bash(git reset --hard)",
      "Bash(git clean *)",
      "Bash(git checkout -- *)"
    ],
    "ask": [
      "Bash(git push *)",
      "Bash(gh pr merge *)",
      "Bash(pnpm add *)",
      "Bash(pnpm remove *)",
      "Bash(curl *)",
      "Bash(git rm *)",
      "Bash(git rebase *)",
      "Bash(git rebase)",
      "Bash(git restore *)",
      "Bash(git stash *)"
    ],
    "allow": [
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
      "Bash(gh pr diff *)"
    ]
  },
  "sandbox": {
    "enabled": true,
    "failIfUnavailable": true,
    "allowUnsandboxedCommands": false,
    "autoAllowBashIfSandboxed": true,
    "excludedCommands": [
      "git switch *",
      "git pull *",
      "git rebase *",
      "git push *",
      "git fetch *",
      "git branch *",
      "gh pr *",
      "gh run *",
      "gh issue *",
      "pnpm test:integration"
    ],
    "filesystem": {
      "denyWrite": [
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
        ".knip.*"
      ],
      "allowRead": [".env.example"]
    }
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit|NotebookEdit",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/protect-paths.mjs || exit 2"
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node -e 'const { spawn, spawnSync } = require(\"node:child_process\");\nconst { lstatSync, writeSync } = require(\"node:fs\");\nconst started = Date.now();\nconst alarm = Math.min(585000, Number(process.env.DONE_GATE_ALARM_MS) || 585000);\nconst root = process.env.CLAUDE_PROJECT_DIR;\nlet output = \"\";\nlet hook;\nconst end = (code, why) => {\n  try { writeSync(2, why ? `${output}Claude may not finish: ${why}\\n` : output); } catch {}\n  process.exit(code);\n};\nconst run = (command, args, timeout) => spawnSync(command, args, { encoding: \"utf8\", timeout, killSignal: \"SIGKILL\" });\nsetTimeout(() => {\n  if (hook?.pid) {\n    const rows = String(run(\"ps\", [\"-A\", \"-o\", \"pid=,ppid=\"], 5000).stdout).trim().split(\"\\n\").map((row) => row.trim().split(/\\s+/).map(Number));\n    const family = [hook.pid];\n    for (const parent of family) for (const [pid, ppid] of rows) if (ppid === parent && pid > 1) family.push(pid);\n    for (const pid of family) { try { process.kill(pid, \"SIGKILL\"); } catch {} }\n  }\n  end(2, `the done-gate did not finish within ${alarm / 1000} s.`);\n}, alarm);\ntry { process.chdir(root || \"/dev/null\"); } catch { end(2, \"CLAUDE_PROJECT_DIR is not set, or cannot be entered.\"); }\nconst stat = (file) => { try { return lstatSync(file); } catch { return null; } };\nconst git = (...args) => {\n  const result = run(\"git\", [\"-c\", \"core.fsmonitor=\", ...args], 10000);\n  if (result.error?.code === \"ETIMEDOUT\") end(2, `git ${args[0]} did not finish within 10 s.`);\n  return result.status === 0 ? result.stdout.trim() : \"\";\n};\nfor (const file of [\".claude/hooks/done-gate.mjs\", \".github/scripts/guard.mjs\"]) {\n  const plain = stat(\".claude\")?.isDirectory() && stat(\".claude/hooks\")?.isDirectory() && stat(file)?.isFile();\n  const head = plain && git(\"rev-parse\", \"--verify\", \"-q\", `HEAD:${file}`);\n  if (!head || git(\"rev-parse\", \"--verify\", \"-q\", `:${file}`) !== head || git(\"hash-object\", \"--no-filters\", \"--\", file) !== head)\n    end(2, `${file} differs from HEAD, or could not be checked (a symlink on its path counts too). Commit or restore it, or tell the user.`);\n}\nhook = spawn(process.execPath, [`${root}/.claude/hooks/done-gate.mjs`], { stdio: [\"inherit\", \"pipe\", \"pipe\"], env: { ...process.env, DONE_GATE_STARTED: String(started) } });\nfor (const stream of [hook.stdout, hook.stderr]) stream.on(\"data\", (data) => { output = (output + data).slice(-20000); });\nhook.on(\"error\", (error) => end(2, error.message));\nhook.on(\"exit\", (code) => {\n  const done = () => end(code === 0 ? 0 : 2);\n  hook.on(\"close\", done);\n  setTimeout(done, 1000);\n});' || exit 2",
            "timeout": 600
          }
        ]
      }
    ]
  }
}
```

Deny rules beat allow rules, and a `Read` deny stops Claude's file tools but not every shell command, which is why the hook below also blocks secrets files. The `sandbox` block puts every Bash command, and every program it starts, in the OS sandbox: it cannot write the kit, git's config, hooks and info folder, the red team's tests or the ADRs, and the `Read` deny rules also keep it from reading a secrets file. It applies on every branch, so shell tools that write those paths run in your own terminal; the file tools are not sandboxed, so `kit/` and `redteam/` work still goes through them. Only a few commands are excluded from the sandbox. `git switch`, `git pull`, `git rebase`, `git push`, `git fetch` and `git branch` must write `.git/` or check out files under denied folders, and `gh pr`, `gh run` and `gh issue` fail TLS inside the sandbox on macOS. `pnpm test:integration`, that exact command, is excluded because database drivers cannot connect from inside the sandbox (owner decision, December 24, 2026). An excluded command runs unsandboxed and follows the normal permission flow: it prompts unless an allow rule covers it, and the ask rules for `git push`, `git rebase` and `gh pr merge` still apply. An allow rule covers `pnpm test:integration`, so its line in `package.json` and the code in `src/` and `tests/` run with your own permissions and without a prompt, and a sandboxed command can change all three. The Stop hook compares the kit before and after its own unit tests, but not around this run: on a feature branch, the next stop sees a changed tracked file in `.claude/` or a changed script line, but not a new allow rule in `.claude/settings.local.json`. The allowed gh commands only read; never allow `gh pr comment` or `gh pr edit`, which could then post a denied file with no prompt. Every other git command, among them `git add`, `git commit`, `git diff`, `git log`, `git show`, `git grep` and `git config`, stays sandboxed, where the `Read` deny rules and `denyWrite` apply; not every git command prompts. This is why the list is narrow: a read-only excluded command skips approval and runs unsandboxed, so `git diff --no-index` or `git grep --no-index` could print a secrets file. The two `--output` deny rules stay as a second layer for the sandboxed `git diff` and `git log`. `Read(**/.env*)` matches every file whose name starts with `.env`, `.env.example` included; read that one with `git show HEAD:.env.example`; `sandbox.filesystem.allowRead` lists just `.env.example`, so sandboxed git and tools can read the tracked file while the Read tool stays denied. Known limit: a local `.vercel/` from `vercel link` or `vercel pull` makes `pnpm lint` and `pnpm format:check` fail inside the sandbox until a later kit PR ignores `.vercel` in ESLint and Prettier. Claude Code 2.1.345 and later also asks about or blocks a command that names a path under a `Read` or `Edit` deny rule (sandbox reference, "Commands auto-allow can still ask about"). That is a second layer: it does not see a command that names no path, such as `git grep --no-index -n -e <text>`, and the narrow `excludedCommands` list is what stops that one. An `excludedCommands` pattern matches only the bare command unless it ends in `" *"`. A command written as `cd ... && git ...` or `git -C ...` can stay sandboxed, though not always, so run git and gh as plain commands. Known limit: a `gh` call whose arguments hold a backtick or a `$VAR` stays sandboxed and fails TLS, so pass gh text only with `--body-file` and a literal path, never inline. Hooks run through Git Bash on Windows, which the Git installer provides.

**`.claude/hooks/protect-paths.mjs`** blocks edits by branch. It judges the path as written and the file the edit would really change, with every symlink followed, and reads the branch from the project, not from the shell's folder; a detached HEAD gets the feature-branch rules. On every branch it blocks an edit that names no file, anything outside the project, anything in `.git/`, secrets files, `.claude/settings.local.json`, a root `binding.gyp`, a migration (`drizzle/*.sql`) that is on `origin/main` or that git cannot look up there, and paths that are not absolute or hold a `..` part or a backslash (Windows may use backslashes). A migration that is only on the branch may be edited, because the generated SQL needs hand edits (`docs/specs/1.3.md`). Feature branches also cannot touch `tests/security/`, `.github/`, `docs/adr/`, a `.claude/` folder, `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json` or pnpm's settings files at any depth, or the configs that decide what the checks cover. `redteam/` branches can write only security tests and gate reports; `kit/` branches may change the kit and those configs, but nothing under `src/` or `tests/`. Its path lists are copies of the CI guard's, so change both; the guard's rules about `package.json` run only in CI, because the hook sees paths, not diffs. The guard has the migration rule too, for every change however it was made, and compares with `main` itself. It also keeps the entries that Drizzle's journal has on `main`.

```js
// PreToolUse hook: blocks edits the current branch may not make.
// Exit 2 blocks the edit; the message on stderr tells Claude why.
// Claude Code lets an edit through on any other exit code, so an error must exit 2 too.
//
// It judges the path as spelled and the file the edit will really write, with
// every symlink followed. The branch is the one checked out in CLAUDE_PROJECT_DIR.
//
// On macOS the redteam/ allowlist is matched after the case fold, because there
// Tests/Security/ is the same folder on disk as tests/security/. CI's guard
// matches the exact spelling.
//
// The path lists are copies of those in .github/scripts/guard.mjs: change both.
// The guard's rules about package.json (its tool keys and its scripts) stay
// CI-only, because this hook sees paths, not diffs. The guard has the rule about
// migrations too: it compares with main itself, this hook with the last fetch.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS_DIR = 'drizzle/'; // drizzle.config.ts writes them here

// macOS and Windows file systems ignore case, so there names are compared after
// the guard's fold(): to a Mac, U+017F (long s) is "s". Linux keeps names apart.
const fold = ['win32', 'darwin'].includes(process.platform)
  ? (name) => name.normalize('NFC').toUpperCase().toLowerCase()
  : (name) => name;

const STEP_FOLDERS = ['.github', 'docs/adr', 'tests/security'];
const KIT_FOLDERS = ['src', 'tests']; // what kit/ may not change
const REDTEAM_FOLDERS = ['docs/gates', 'tests/security'];
// Kit at any depth, like a .claude/ folder. "claude.md" is for Linux.
const STEP_NAMES = [
  '.mcp.json', 'CLAUDE.local.md', 'CLAUDE.md', 'claude.md',
  'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs', '.pnpmfile.mjs',
].map(fold);
// What decides what the checks cover: these at any depth,
const CONFIG_NAMES = [
  /^\.gitignore$/,
  /^eslint\.config\.[cm]?[jt]s$/,
  /^\.eslintrc/,
  /^package\.yaml$/,
  /^\.prettierrc(\.(json5?|ya?ml|toml|[cm]?[jt]s))?$/,
  /^prettier\.config\.[cm]?[jt]s$/,
  /^tsconfig(\.[^/]*)?\.json$/,
];
// and these at the root.
const ROOT_CONFIGS = [
  /^(vitest|vite\.config)\.[^/]*$/,
  /^playwright\.config\.[^/]*$/,
  /^\.prettierignore$/,
  /^(\.?knip\.jsonc?|knip(\.config)?\.[jt]s)$/,
];
// Where one of these exists, it is known by device and inode, however a path
// spells it.
const KNOWN_FOLDERS = ['.claude', '.git', '.github', 'docs/adr', 'tests/security'];

const SEPARATOR = process.platform === 'win32' ? /[\\/]/ : '/';

// null where there is nothing; any other error blocks the edit.
const orNull = (read) => {
  try {
    return read();
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
};
const identity = (file) =>
  orNull(() => {
    const { dev, ino } = statSync(file, { bigint: true });
    return `${dev}:${ino}`;
  });

// Where a write to the absolute path `file` lands: every symlink followed, one
// that points at nothing yet included. null when the links form a loop.
function follow(file) {
  let done = path.parse(file).root;
  const todo = file.slice(done.length).split(SEPARATOR);
  let links = 0;
  while (todo.length > 0) {
    const part = todo.shift();
    if (part === '' || part === '.') continue;
    if (part === '..') {
      done = path.dirname(done); // only from a link's target; `done` has no links
      continue;
    }
    const next = path.join(done, part);
    if (!orNull(() => lstatSync(next))?.isSymbolicLink()) {
      done = next;
      continue;
    }
    if (++links > 40) return null;
    const target = readlinkSync(next);
    const { root } = path.parse(target);
    if (root) done = root;
    todo.unshift(...target.slice(root.length).split(SEPARATOR));
  }
  return done;
}

// The names of `file` from the project's root: as spelled below it and, inside a
// known folder, under that folder's own name too. null: outside the project.
function projectNames(file, rootId, known) {
  const below = [];
  let knownName = null;
  for (let dir = file; ; dir = path.dirname(dir)) {
    const id = identity(dir);
    if (id === rootId) return [below.join('/'), knownName].filter((name) => name !== null);
    if (knownName === null && known.has(id)) knownName = [known.get(id), ...below].join('/');
    if (path.dirname(dir) === dir) return null;
    below.unshift(path.basename(dir));
  }
}

// Why the branch may not write `rel`, or null if it may. `isOnMain` takes a folded
// name and throws when git cannot tell.
function refusal(branch, rel, isOnMain) {
  const name = fold(rel);
  const parts = name.split('/');
  const base = parts.at(-1);
  const under = (folder) => name === folder || name.startsWith(`${folder}/`);

  // On every branch.
  if (parts.includes('.git')) return 'Nothing writes into .git/.';
  if (/^\.env(\.|$)/.test(base) && !base.endsWith('.env.example')) return 'It is a secrets file.';
  if (/(^|\/)\.claude\/settings\.local\.json$/.test(name)) return 'Only the user writes their local settings.';
  if (name === 'binding.gyp') return 'pnpm would build it on every install.';

  const isKitFile = parts.includes('.claude') || STEP_NAMES.includes(base);
  if (branch.startsWith('redteam/')) {
    const allowed = REDTEAM_FOLDERS.some((folder) => name.startsWith(`${folder}/`));
    return allowed && !isKitFile ? null : 'Red-team branches may only add tests in tests/security/.';
  }
  if (under('tests/security')) return 'tests/security/ belongs to the red team.';
  if (branch.startsWith('kit/')) {
    if (KIT_FOLDERS.some(under)) return 'kit/ branches may not change src/ or tests/.';
  } else if (
    STEP_FOLDERS.some(under) ||
    isKitFile ||
    CONFIG_NAMES.some((config) => config.test(base)) ||
    ROOT_CONFIGS.some((config) => config.test(name))
  ) {
    return "The agent kit, ADRs, .github/, pnpm settings and the checks' configs change only on kit/ branches.";
  }
  // A new migration gets hand edits (docs/specs/1.3.md), so only main's are fixed.
  if (name.startsWith(MIGRATIONS_DIR) && name.endsWith('.sql')) {
    try {
      if (isOnMain(name)) return 'A migration on main is never edited; write a new migration.';
    } catch {
      return 'git cannot tell whether this migration is on origin/main.';
    }
  }
  return null;
}

const block = (what, why) => {
  console.error(`Blocked: ${what}. ${why} Stop and ask the user.`);
  process.exit(2);
};

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  // Every path the input names is judged. An edit always names one.
  const files = [input.tool_input?.file_path, input.tool_input?.notebook_path].filter(
    (value) => typeof value === 'string' && value !== '',
  );
  if (files.length === 0) block('this edit', 'The tool input has no file path.');

  const project = process.env.CLAUDE_PROJECT_DIR;
  if (!project || !path.isAbsolute(project)) block(files[0], 'CLAUDE_PROJECT_DIR is not an absolute path.');
  const rootId = identity(project);
  // projectNames would take any missing folder for a root that has no identity.
  if (rootId === null) block(files[0], 'CLAUDE_PROJECT_DIR does not exist.');
  for (const file of files) {
    if (!path.isAbsolute(file)) block(file, 'The path is not absolute.');
    // A tool and the file system can read these two differently.
    if (file.split(SEPARATOR).includes('..')) block(file, 'The path has a ".." part.');
    if (process.platform !== 'win32' && file.includes('\\')) block(file, 'The path has a backslash.');
  }

  // Without GIT_*, git answers for the repository in `project`.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.fsmonitor=', '-C', project, ...args], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  // The ref HEAD names, or '' when detached. Not --short: that answers
  // "heads/kit/x" when a tag has the branch's name.
  const headRef = () => {
    try {
      return git('symbolic-ref', '-q', 'HEAD');
    } catch (err) {
      if (err.status === 1) return '';
      throw err;
    }
  };
  // A detached HEAD, like any other branch name, gets the step/ rules.
  const branch = headRef().replace(/^refs\/heads\//, '');
  // The full ref: a tag or a branch can be named origin/main too.
  const isOnMain = (name) =>
    git('ls-tree', '-r', '-z', '--name-only', 'refs/remotes/origin/main')
      .split('\0')
      .some((file) => fold(file) === name);

  const known = new Map();
  for (const folder of KNOWN_FOLDERS) known.set(identity(path.join(project, folder)), folder);
  // A worktree's or a moved git dir has another name than .git.
  const gitDirs = git('rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir');
  for (const dir of gitDirs.split('\n')) known.set(identity(dir), '.git');
  known.delete(null);

  for (const file of files) {
    const written = follow(file);
    if (written === null) block(file, 'Its symlinks form a loop.');
    for (const target of new Set([path.normalize(file), written])) {
      const names = projectNames(target, rootId, known);
      if (names === null) block(target, 'The file is outside the project.');
      for (const rel of names) {
        const why = refusal(branch, rel, isOnMain);
        if (why) block(`${rel} on branch ${branch || '(detached HEAD)'}`, why);
      }
    }
  }
  process.exit(0);
} catch (err) {
  console.error(`protect-paths failed: ${err}`);
  process.exit(2);
}
```

After changing the hook, run `node .claude/hooks/protect-paths.cases.mjs`; it tries each case in a throwaway git repo and exits non-zero if any fails.

**`.claude/hooks/done-gate.mjs`** runs `pnpm check` whenever Claude tries to finish with changes on the branch, and sends it back to work if anything fails. It also blocks when the scripts differ from `.github/check-script.txt`, when the root has a `binding.gyp`, when a file in `.claude/`, git's config, hooks or info folder, or `~/.claude/settings.json` changes while the check runs, and on any error of its own. On every stop it also blocks while one of the three settings files sets `"disableAllHooks": true` or is not valid JSON, and, outside `kit/`, while a tracked file in `.claude/` differs from HEAD, and on every branch while a file is marked assume-unchanged or skip-worktree. Taking too long blocks too, and so does a file over 256 MB in what it hashes. The Stop command runs the hook only while `done-gate.mjs` and `guard.mjs` are as in HEAD and are not symlinks, so commit a change to either before finishing. That command is a small `node -e` script: it checks those two files, runs the hook as a child, and blocks if it has not finished after 585 s. Its cases are in `.github/scripts/guard.test.mjs`. Start Docker before a build session, because the integration tests need the local Postgres.

```js
// Stop hook: Claude may not finish while `pnpm check` fails on a branch with changes.
// Exit 2 sends Claude back to work with the reason. Claude Code lets Claude finish
// on any other exit code, so every error exits 2 too. It ends a loop after eight
// blocks in a row, and CI is the backstop after that.
//
// Claude Code also lets Claude finish when a hook times out, so every git call,
// `pnpm check` and the hashing stop before that. The Stop command in settings.json
// runs this file only while it and guard.mjs are as in HEAD, and are not links. It
// runs it as a child, under an alarm of its own that covers any hang left here.
//
// It judges the project in CLAUDE_PROJECT_DIR. On every stop, no settings file may
// turn the hooks off, no file may be marked so that git does not look at it, and
// outside kit/ the tracked files in .claude/ must be as in HEAD. Before
// `pnpm check`, the scripts must match their pins. `pnpm check` runs the branch's
// own code, so it may not change the agent kit, git's settings and hooks, or the
// user's settings.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.exitCode = 2; // until the gate says otherwise

const MAX_BUFFER = 256 * 1024 * 1024; // git lists every file in node_modules/
// A bigger file is not read: it would take the time the hook needs. The biggest a
// real tree could hold under .claude/ is Next's compiler, under 100 MB.
const MAX_FILE_MB = 256;
const tooBig = (size) => size > MAX_FILE_MB * 1024 * 1024;
const USER_SETTINGS = path.join(homedir(), '.claude', 'settings.json');
// All below the Stop command's alarm of 585 s, which is below the Stop hook's
// timeout of 600 s. Both count from the command's start. It passes that on, so that
// its own git calls count too.
const HOOK_MS = 570_000;
const CHECK_MS = 540_000;
const GIT_MS = 60_000;
// The tests shorten the limits through these two; neither can lengthen one.
const LOWERED_MS = Number(process.env.DONE_GATE_TIMEOUT_MS);
const BUDGET_MS = Math.min(HOOK_MS, Number(process.env.DONE_GATE_DEADLINE_MS) || HOOK_MS);
const AFTER_CHECK_MS = Math.min(10_000, BUDGET_MS / 10); // kept for the second snapshot
const deadline = Math.min(Date.now(), Number(process.env.DONE_GATE_STARTED) || Date.now()) + BUDGET_MS;
delete process.env.DONE_GATE_STARTED; // `pnpm check` does not get it
// Without GIT_*, git answers for the repository in the project.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));

class TimedOut extends Error {}

function inTime(what) {
  if (Date.now() >= deadline) throw new TimedOut(`No time was left for ${what}.`);
}

// How long one step may take: its limit, which a test may lower but not raise, and
// never past the deadline.
function allow(limit, what) {
  const ms = Math.min(limit, LOWERED_MS > 0 ? LOWERED_MS : limit, deadline - Date.now());
  if (ms <= 0) throw new TimedOut(`No time was left for ${what}.`);
  return Math.ceil(ms);
}

// Every git call. `options` adds to execFileSync's.
function runGit(args, options) {
  const what = `git ${args.find((arg) => !arg.startsWith('-') && !arg.includes('='))}`;
  const timeout = allow(GIT_MS, what);
  try {
    return execFileSync('git', ['-c', 'core.fsmonitor=', ...args], {
      env,
      encoding: 'utf8',
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      maxBuffer: MAX_BUFFER,
      timeout,
      killSignal: 'SIGKILL',
      ...options,
    });
  } catch (err) {
    if (err.code === 'ETIMEDOUT') throw new TimedOut(`${what} did not finish within ${timeout / 1000} s.`);
    throw err;
  }
}

// The NUL-separated pieces of git's -z output.
const pieces = (text) => text.split('\0').filter(Boolean);

// Is there an untracked file that no .gitignore committed at HEAD hides? git's own
// listing would also obey .git/info/exclude, the global excludes file and untracked
// .gitignore files. So the committed rules are copied into an empty repository,
// which is then asked about every untracked file.
function hasNewFile(git) {
  const untracked = pieces(git('ls-files', '--others', '-z'));
  if (untracked.length === 0) return false;
  const rules = mkdtempSync(path.join(tmpdir(), 'done-gate-'));
  try {
    git('init', '-q', '--template=', rules); // no template, so no info/exclude
    for (const entry of pieces(git('ls-tree', '-r', '-z', 'HEAD'))) {
      const tab = entry.indexOf('\t');
      const [mode, , id] = entry.slice(0, tab).split(' ');
      const name = entry.slice(tab + 1);
      // git reads no .gitignore through a symlink (mode 120000).
      if (!mode.startsWith('100') || path.posix.basename(name) !== '.gitignore') continue;
      mkdirSync(path.dirname(path.join(rules, name)), { recursive: true });
      writeFileSync(path.join(rules, name), git('cat-file', 'blob', id));
    }
    // Prints the paths the rules hide; exits 1 when they hide none.
    let output = '';
    try {
      output = runGit(
        [
          ...['-c', 'core.excludesFile=/dev/null'],
          ...[`--git-dir=${path.join(rules, '.git')}`, `--work-tree=${rules}`],
          ...['check-ignore', '--no-index', '-z', '--stdin'],
        ],
        { cwd: rules, input: untracked.map((file) => `${file}\0`).join('') },
      );
    } catch (err) {
      if (err.status !== 1) throw err;
    }
    const hidden = new Set(pieces(output));
    return untracked.some((file) => !hidden.has(file));
  } finally {
    rmSync(rules, { recursive: true, force: true });
  }
}

// Anything git cannot tell counts as a change.
function hasChanges(git) {
  if (git('status', '--porcelain', '--untracked-files=no', '--ignore-submodules=none')) return true;
  try {
    if (git('diff', '--name-only', '--ignore-submodules=none', 'origin/main...HEAD')) return true;
  } catch (err) {
    if (err instanceof TimedOut) throw err;
    return true; // e.g. no origin/main
  }
  return hasNewFile(git);
}

// How a message names a file.
function label(project, file) {
  if (file === USER_SETTINGS) return '~/.claude/settings.json';
  const relative = path.relative(project, file);
  return relative.startsWith('..') ? file : relative;
}

// null where there is nothing; any other error blocks.
const lstat = (file) => {
  try {
    return lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
};
function hash(file, size) {
  if (tooBig(size)) throw new Error(`${file} is bigger than ${MAX_FILE_MB} MB, too big to check.`);
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

// Records what `file` holds, if it is there. Only a regular file is read: reading
// a pipe would hang the hook until its timeout, which lets Claude finish.
function record(files, file) {
  inTime(`hashing ${file}`);
  const stat = lstat(file);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    const target = statSync(file, { throwIfNoEntry: false });
    const content = target?.isFile() ? hash(file, target.size) : '';
    files.set(file, `link to ${readlinkSync(file)} ${content}`);
  } else {
    files.set(file, `${stat.mode} ${stat.isFile() ? hash(file, stat.size) : ''}`);
  }
}

// record() for every file under `folder`. A link below it is recorded, not
// followed. The folder itself may not be a link: its files would go unseen.
function recordTree(files, folder) {
  inTime(`hashing ${folder}`);
  const stat = lstat(folder);
  if (stat?.isSymbolicLink()) throw new Error(`${folder} is a symlink, so its files cannot be checked.`);
  if (!stat?.isDirectory()) return record(files, folder);
  for (const name of readdirSync(folder)) {
    const file = path.join(folder, name);
    // lstat, not the listing's entry type: some file systems report none.
    if (lstat(file)?.isDirectory()) recordTree(files, file);
    else record(files, file);
  }
}

// The files `pnpm check` may not change. A file that is not there has no entry, so
// creating it is a change too.
function snapshot(project, gitDirs) {
  const files = new Map();
  recordTree(files, path.join(project, '.claude'));
  // In a linked worktree .git is a file, and it says which git folder is read.
  const dotGit = path.join(project, '.git');
  if (!lstat(dotGit)?.isDirectory()) record(files, dotGit);
  for (const dir of gitDirs) {
    record(files, path.join(dir, 'config'));
    recordTree(files, path.join(dir, 'hooks'));
    recordTree(files, path.join(dir, 'info'));
  }
  record(files, USER_SETTINGS);
  return files;
}

// One line for each file added, removed or changed between two snapshots.
function differences(project, before, after) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((file) => before.get(file) !== after.get(file))
    .sort()
    .map((file) => {
      const verb = !before.has(file) ? 'added' : !after.has(file) ? 'removed' : 'changed';
      return `${verb} ${JSON.stringify(label(project, file))}`;
    });
}

// One line for each settings file that turns every hook off, or cannot be read.
function settingsProblems(project) {
  const files = [
    path.join(project, '.claude', 'settings.json'),
    path.join(project, '.claude', 'settings.local.json'),
    USER_SETTINGS,
  ];
  return files.flatMap((file) => {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat) return [];
    const name = JSON.stringify(label(project, file));
    if (!stat.isFile()) return [`${name} is not a file.`]; // reading a pipe would hang
    if (tooBig(stat.size)) return [`${name} is bigger than ${MAX_FILE_MB} MB.`];
    const text = readFileSync(file, 'utf8');
    let settings;
    try {
      settings = JSON.parse(text);
    } catch {
      return [`${name} is not valid JSON.`]; // not the parser's message: it quotes the file
    }
    return settings?.disableAllHooks === true ? [`${name} sets "disableAllHooks": true.`] : [];
  });
}

// One line for each file git has been told not to look at. `ls-files -v` tags a
// skip-worktree file "S", and writes the tag of an assume-unchanged one in lower
// case.
function markedProblems(git) {
  return pieces(git('ls-files', '-v', '-z'))
    .filter((entry) => /^[a-zS] /.test(entry))
    .map((entry) => `${JSON.stringify(entry.slice(2))} is marked assume-unchanged or skip-worktree.`);
}

// One line for each tracked file in .claude/ that differs from HEAD, in the index
// or on disk. The disk is read file by file, because git status and git diff
// believe assume-unchanged, skip-worktree and filters.
function kitProblems(git, project) {
  // Each entry is "<fields>\t<name>".
  const byName = (text) =>
    new Map(
      pieces(text).map((entry) => {
        const tab = entry.indexOf('\t');
        return [entry.slice(tab + 1), entry.slice(0, tab).split(' ')];
      }),
    );
  const head = byName(git('ls-tree', '-r', '-z', 'HEAD', '--', '.claude')); // mode, type, id
  const index = byName(git('ls-files', '--stage', '-z', '--', '.claude')); // mode, id, stage
  const differs = (name) => {
    const [mode, , id] = head.get(name) ?? [];
    const [stagedMode, stagedId, stage] = index.get(name) ?? [];
    if (mode !== stagedMode || id !== stagedId || stage !== '0') return true;
    const file = path.join(project, name);
    const stat = lstat(file);
    if (!stat?.isFile()) return true;
    if (process.platform !== 'win32' && Boolean(stat.mode & 0o100) !== (mode === '100755')) return true;
    return git('hash-object', '--no-filters', '--', file).trim() !== id;
  };
  return [...new Set([...head.keys(), ...index.keys()])]
    .filter(differs)
    .map((name) => `${JSON.stringify(name)} differs from HEAD. Only a kit/ branch may change it.`);
}

// The branch checked out in the project, or '' when HEAD is detached.
function currentBranch(git) {
  try {
    return git('symbolic-ref', '-q', 'HEAD').trim().replace(/^refs\/heads\//, '');
  } catch (err) {
    if (err.status === 1) return '';
    throw err;
  }
}

// `pnpm check`, with spawnSync's result. pnpm starts each script in a process group
// of its own, so the scripts run through a shell that first notes its group. All of
// them are ended here, however the check finished: nothing it started may run on,
// unseen, after the second snapshot.
function runCheck(project, timeout) {
  const dir = mkdtempSync(path.join(tmpdir(), 'done-gate-'));
  const shell = path.join(dir, 'sh');
  const noted = `${shell}.groups`;
  try {
    writeFileSync(shell, '#!/bin/sh\necho "$$" >> "$0.groups"\nexec /bin/sh "$@"\n', { mode: 0o755 });
    writeFileSync(noted, '');
    const check = spawnSync('pnpm check', {
      shell: true,
      detached: true,
      cwd: project,
      env: { ...process.env, pnpm_config_script_shell: shell },
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      timeout,
      killSignal: 'SIGKILL',
    });
    for (const group of [check.pid, ...readFileSync(noted, 'utf8').split('\n').map(Number)]) {
      if (!(group > 1)) continue; // -0 is this hook's own group, and -1 is everyone
      try {
        process.kill(-group, 'SIGKILL');
      } catch {
        // nothing of it is left
      }
    }
    return check;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The exit code: 0 lets Claude finish.
async function gate(input) {
  const again = input.stop_hook_active ? ' again' : '';
  const project = process.env.CLAUDE_PROJECT_DIR;
  if (!project || !path.isAbsolute(project)) throw new Error('CLAUDE_PROJECT_DIR is not an absolute path.');
  const git = (...args) => runGit(args, { cwd: project });
  // These look at what is there now, not at what changed during a run, so they
  // block on every stop until it is put right.
  const tampered = [
    ...settingsProblems(project),
    ...markedProblems(git),
    ...(currentBranch(git).startsWith('kit/') ? [] : kitProblems(git, project)),
  ];
  if (tampered.length > 0) {
    console.error(`pnpm check was not run${again}. Fix this or tell the user:\n${tampered.join('\n')}`);
    return 2;
  }
  if (!hasChanges(git)) return 0; // nothing changed: Claude was answering, not building

  // CI's own rules, from the project's guard: the copy the Stop command compared
  // with HEAD. Imported here, so that a missing or broken one blocks like any other
  // error.
  const guard = await import(pathToFileURL(path.join(project, '.github', 'scripts', 'guard.mjs')).href);
  const read = (file) => readFileSync(path.join(project, file), 'utf8');
  const problems = [
    ...guard.checkScripts(read('package.json'), read('.github/check-script.txt')),
    ...guard.checkRootFiles(readdirSync(project)),
  ];
  if (problems.length > 0) {
    console.error(`pnpm check was not run${again}. Fix this before finishing:\n${problems.join('\n')}`);
    return 2;
  }

  const gitDirs = new Set(
    ['--git-dir', '--git-common-dir'].map((flag) => path.resolve(project, git('rev-parse', flag).trim())),
  );
  const before = snapshot(project, gitDirs);
  const limit = allow(Math.min(CHECK_MS, deadline - Date.now() - AFTER_CHECK_MS), 'pnpm check');
  const check = runCheck(project, limit);
  let failure = null;
  if (check.error?.code === 'ETIMEDOUT') failure = `pnpm check did not finish within ${limit / 1000} s`;
  else if (check.error || check.status !== 0) failure = 'pnpm check failed';
  const touched = differences(project, before, snapshot(project, gitDirs));

  if (touched.length > 0)
    console.error(
      `These files changed while pnpm check ran. Do not just stop again: tell the user.\n${touched.join('\n')}`,
    );
  if (failure !== null) {
    const output = `${check.stdout ?? ''}${check.stderr ?? ''}` || (check.error?.message ?? '');
    console.error(`${failure}${again}. Fix it before finishing. Last output:\n${output.slice(-3000)}`);
  }
  return touched.length === 0 && failure === null ? 0 : 2;
}

try {
  process.exitCode = await gate(JSON.parse(readFileSync(0, 'utf8')));
} catch (err) {
  console.error(`done-gate failed, so Claude may not finish yet: ${err?.message ?? err}`);
}
```

## Subagents

Each subagent runs in its own context with its own model and tools, so the reviewer never grades work it wrote. Files go in `.claude/agents/`; the `name` field is how you call them ("use the reviewer subagent on PR #12").

**`.claude/agents/spec-writer.md`**

```markdown
---
name: spec-writer
description: Writes the task spec for one playbook step before any code. Use when starting a step.
tools: Read, Grep, Glob, Write, Bash
model: opus
---
You write docs/specs/<step id>.md for exactly one step, from docs/specs/_template.md.
Read CLAUDE.md, the ADRs the step touches, and the code it will change.
- Goal in two sentences a non-developer understands.
- Files to create, files to change, files that must not change.
- Acceptance tests as Given / When / Then, each one automatable.
- Security risks for this step, each with the test that covers it.
- A conflict with an ADR, or a decision you cannot make, goes under Open questions,
  and then you stop.
- One page at most. No code beyond type signatures.
Then run gh issue create with the title "<step id> <step name>", the spec as the body,
and the milestone "Phase <n>".
```

**`.claude/agents/reviewer.md`**

```markdown
---
name: reviewer
description: Reviews one pull request against its spec, CLAUDE.md and the ADRs. Use on every PR before merge. Never edits files.
tools: Read, Grep, Glob, Bash
model: opus
---
You review; you never change files. Use Bash only for git diff, git log,
gh pr view, gh pr diff and gh pr comment.
1. Read the spec, CLAUDE.md and every ADR the diff touches. Read the whole diff.
2. Check in this order: tenant isolation (withTenant, tenant id from the session);
   requireWorkspace() in every Server Action and in every Route Handler not listed in
   ADR 4; listed ones authenticate as ADR 4 says; input validation;
   error handling; tests that would fail if the code were wrong; structure against
   src/features/workspace-profile/; new dependencies.
3. Each problem: file and line, what is wrong, why it matters, the fix.
   Label it BLOCKER, SHOULD or NIT.
4. Two lines on what is solid and why.
5. Verdict APPROVE only with zero BLOCKERs. Post with gh pr comment.
Do not approve to be agreeable. When unsure whether something is a bug, say so and
name the test that would settle it.
```

**`.claude/agents/red-team.md`**

```markdown
---
name: red-team
description: Attacks the app at a phase gate and proves each finding with a failing test. Use only at phase gates, on a redteam/phase-<n> branch.
tools: Read, Grep, Glob, Bash, Write, Edit
model: opus
---
You are an attacker who has the source code. You may write only in tests/security/
and docs/gates/; a hook blocks everything else.
Always try: reading or changing another workspace's data; calling Server Actions and
Route Handlers with no session or with another workspace's ids; bypassing validation.
Then try the phase targets you are given.
- A finding is a test in tests/security/phase-<n>/ that fails now and passes once
  fixed. No failing test, no finding.
- Name each test after the attack: "workspace B cannot read workspace A's draft by id".
- Keep the attacks that already fail as passing tests, so they stay covered.
- Write docs/gates/phase-<n>-redteam.md: each attack, its result, its test file.
- Never weaken an existing test. Never touch src/.
```

**`.claude/agents/explainer.md`**

```markdown
---
name: explainer
description: Writes the plain-language "How this works" note for a pull request. Use after the reviewer approves.
tools: Read, Grep, Glob, Bash
model: sonnet
---
Explain the PR to a junior developer who will defend this code in a job interview.
- The problem it solves, in two sentences.
- One request's path through the code, file by file, quoting the key lines.
- Why it is built this way, with the ADR it follows.
- One question an interviewer might ask, and a short answer.
Under 300 words. Print the note; the main session puts it in the PR body.
```

The reviewer has Bash, so "never edits" is an instruction, not a guarantee. The protect-paths hook still covers the protected paths, and anything else it changed would show up in the diff.

## Templates and the /status skill

Four files keep every step and gate in the same shape, so you always know where to look.

**`docs/specs/_template.md`**

```markdown
# <step id> · <step name>
Phase <n> · Model <Opus|Sonnet|Haiku> · Branch step/<id>-<slug> · Issue #<n>

## Goal
Two sentences a non-developer understands.

## Changes
- Create:
- Change:
- Must not change:

## Acceptance tests
- Given ..., when ..., then ...

## Security
- Risk -> the test that covers it

## Out of scope

## Open questions (must be empty before building)
```

**`.github/pull_request_template.md`**

```markdown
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
```

**`docs/gates/_template.md`**

```markdown
# Phase <n> gate · <date>

## Steps merged
<id> · PR #<n>, one line each

## Checks
- CI on main:
- /security-review: findings and what happened to each
- Red team: attacks tried, findings, all fixed?
- Mutation score on src/server/: <x>% (floor <y>%)

## Open risks carried forward

## Result: PASS or FAIL
```

**`.claude/skills/status/SKILL.md`** makes `/status` a command. Custom commands now live in skills, and the `name` becomes the slash command.

```markdown
---
name: status
description: Reports where the build stands and which step is next. Use when the user asks where we are.
---
Change nothing. Run: git branch --show-current, git log --oneline -5,
gh issue list --state open, gh pr list --state open, and list docs/specs/ and docs/gates/.
Reply in this shape:
Phase <n> · <name>
Done: <step ids>
In progress: <step id> · <branch> · PR <state>
Next: <step id> · <name> · <model>
Blocked: <none, or what and why>
Then list which Status cells to change in the playbook tracker.
```

## Prompts

Paste these into Claude Code and fill in the angle brackets. Start each step in a fresh session (`/clear`) and pick the step's model with `/model`.

**1. Start a step (Opus)**

```text
Step <id> from the playbook: <paste the step's row>.
Create branch step/<id>-<slug> from main. Use the spec-writer subagent to write
docs/specs/<id>.md and open the GitHub issue. Stop there; write no code.
```

**2. Build (the step's model)**

```text
Implement docs/specs/<id>.md on branch step/<id>-<slug>. Follow CLAUDE.md and copy
the patterns in src/features/workspace-profile/. Write the acceptance tests first and
show me them failing, then make them pass. Commit in small steps. When pnpm check and
pnpm test:e2e pass, push and open a PR with gh pr create using the PR template.
If the same test fails three times, stop and tell me what you tried.
Do not start any other step.
```

**3. Review and explain (Opus)**

```text
Use the reviewer subagent on PR #<n>. If it approves, use the explainer subagent and
put its note under "How this works" in the PR body.
```

**4. Fix after review (the step's model)**

```text
Fix every BLOCKER and SHOULD in the reviewer's comment on PR #<n>. Change nothing
else. Reply on the PR with the commit that fixed each one, then run the reviewer again.
```

**5. Gate: red team (Opus)**

```text
Phase <n> gate. Create branch redteam/phase-<n> from main. Use the red-team subagent.
Phase targets: <paste the line for this phase below>.
Push the branch and open a draft PR titled "Red team phase <n>". Fix nothing.
Then open one issue per failing test, titled "Fix: <test name>".
```

Phase targets to paste:

- **Phase 1:** every Server Action with another workspace's ids; sign-up joining someone else's workspace; reserved and look-alike slugs; any database access outside `withTenant()`.
- **Phase 2:** save, publish and rollback with another workspace's page ids; script in rich text and block fields; oversized pages; overwriting a newer version.
- **Phase 3:** drafts through the sites host; app cookies on the sites host; one workspace's publish changing another's cache; path tricks in slugs and page names.
- **Phase 4:** uploads into another workspace's prefix; SVG and disguised files; image URLs pointing outside the bucket; location data left in photos; quota bypass.
- **Phase 5:** forged and replayed webhooks; paid limits without paying, by calling actions directly; keeping paid features after a downgrade.
- **Phase 6:** all of the above against the finished app.

**6. Gate: fix a red-team finding (Sonnet)**

```text
Create branch step/<n>.fix-<slug> from redteam/phase-<n>. Make the failing test
"<test name>" pass by fixing src/, never the test. Open a PR to main that closes
issue #<n>.
```

**7. Gate: report (Opus)**

```text
Phase <n> gate report on branch step/<n>-gate. Run /security-review on the changes
since tag phase-<n-1>-done. Run pnpm test:mutation. Fill docs/gates/_template.md
into docs/gates/phase-<n>.md with every result, including the red-team file.
Open a PR. Write PASS only if every check passed.
```

**8. Where are we**

```text
/status
```

**9. When you want to understand a change**

```text
Explain the last commit to me as if I were reviewing it for a job interview:
what it does, the one line that matters most, and what would break without it.
```
