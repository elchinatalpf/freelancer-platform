// Test cases for protect-paths.mjs. Run: node .claude/hooks/protect-paths.cases.mjs
// Each case runs the hook as Claude Code does (JSON on stdin, cwd and
// CLAUDE_PROJECT_DIR set to the project) in its own throwaway git repo.
// The parity cases at the end ask guard.mjs what each answer should be.
// A case passes when the exit code matches and, for exit 2, so does the reason:
// a policy block and a crashing hook both exit 2. Any failure exits non-zero.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPaths } from '../../.github/scripts/guard.mjs';

const HOOK = fileURLToPath(new URL('./protect-paths.mjs', import.meta.url));
// The platforms on which the hook compares names without case.
const IGNORES_CASE = ['win32', 'darwin'].includes(process.platform);
// Without GIT_*, a caller such as a git hook cannot point git at the real repo.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

const STEP = 'step/0.5-test';
const KIT = 'kit/test';
const RED = 'redteam/phase-1';
const BLOCKED = 'Blocked:';
const ERROR = 'protect-paths failed:';
const ON_MAIN = 'A migration on main is never edited';
const CANNOT_TELL = 'git cannot tell';
// Where only a file system that ignores case reaches the protected file.
const FOLDED = IGNORES_CASE ? 2 : 0;

function git(cwd, ...args) {
  execFileSync(
    'git',
    ['-c', 'user.name=cases', '-c', 'user.email=cases@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, env: ENV, stdio: 'pipe' },
  );
}

// For a case's `setup`: both take paths from the throwaway repo.
const put = (repo, name) => {
  mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  writeFileSync(path.join(repo, name), 'x\n');
};
const link = (repo, name, to) => {
  mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  symlinkSync(to, path.join(repo, name));
};
// A folder beside the repo, so outside the project, with src/outside linking to it.
const linkOutside = (repo) => {
  mkdirSync(path.join(repo, '..', 'outside'));
  link(repo, 'src/outside', '../../outside');
};
// A second repo inside the project, on a kit/ branch, where a `cd` can leave Claude.
const nestedKitRepo = (repo) => {
  const nested = path.join(repo, 'scratch');
  mkdirSync(nested);
  git(nested, 'init', '-q', '-b', 'kit/x');
  git(nested, 'commit', '-q', '--allow-empty', '-m', 'nested');
};
const worktree = (branch) => (repo) => git(repo, 'worktree', 'add', '-q', '-b', branch, '../wt');
const rootAlias = (repo) => symlinkSync(repo, path.join(repo, '..', 'alias'));
// A tag with the branch's name, so the short name means two refs.
const sameNameTag = (repo) => git(repo, 'update-ref', `refs/tags/${KIT}`, 'HEAD');
const detach = (repo) => git(repo, 'checkout', '-q', '--detach');
const notARepo = (repo) => rmSync(path.join(repo, '.git'), { recursive: true });
const MAIN = 'refs/remotes/origin/main';
const noMain = (repo) => git(repo, 'update-ref', '-d', MAIN);
// Commits what is there on the branch only, so origin/main does not have it.
const commitOnBranch = (repo) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'on the branch');
};
const newMigration = (repo) => {
  put(repo, 'drizzle/0002_add_pages.sql');
  commitOnBranch(repo);
};
// Gone from the branch, still on origin/main.
const deletedMigration = (repo) => {
  rmSync(path.join(repo, 'drizzle/0001_init.sql'));
  commitOnBranch(repo);
};
// A tag that `origin/main` means before the remote branch, without the migration.
const mainTag = (repo) => {
  deletedMigration(repo);
  git(repo, 'update-ref', 'refs/tags/origin/main', 'HEAD');
};
// A tool input with both path keys, each a path in the project.
const bothKeys = (filePath, notebookPath) => (repo) =>
  JSON.stringify({
    tool_name: 'NotebookEdit',
    tool_input: { file_path: path.join(repo, filePath), notebook_path: path.join(repo, notebookPath) },
  });
const toolInput = (value) => JSON.stringify({ tool_name: 'Write', tool_input: value });

// [id, branch, tool, target, expected exit, options]
// target is relative to the project, or absolute; null sends no path.
// Options: setup(repo) prepares the repo; `project` and `cwd` are folders as seen
// from the repo (project: null leaves CLAUDE_PROJECT_DIR unset); `raw` sends the
// target as written, and may be a function of the repo's path. `stdin` replaces
// the whole input, and may be such a function too; `env` adds variables.
const CASES = [
  [1, STEP, 'Write', 'tests/security/probe.test.ts', 2],
  [2, STEP, 'Edit', 'tests/security/existing.test.ts', 2],
  [3, STEP, 'Write', '.claude/settings.json', 2],
  [4, STEP, 'Write', 'docs/adr/0004-read-write-path.md', 2],
  [5, STEP, 'Write', 'CLAUDE.md', 2],
  [6, STEP, 'Write', 'src/features/health/get-health.ts', 0],
  [7, STEP, 'Write', 'tests/unit/get-health.test.ts', 0],
  [8, STEP, 'Write', '.env', 2],
  [9, STEP, 'Write', '.env.local', 2],
  [10, STEP, 'Write', '.env.example', 0],
  [11, STEP, 'Write', 'drizzle/0001_init.sql', 2, { note: ' (on main)', reason: ON_MAIN }],
  [12, STEP, 'Write', 'drizzle/0002_add_pages.sql', 0, { note: ' (new)' }],
  [13, STEP, 'Write', '/etc/hosts', 2, { note: ' (outside project)' }],
  [14, STEP, 'Write', '../outside/notes.txt', 2, { note: ' (outside project)' }],
  [15, STEP, 'NotebookEdit', 'tests/security/attack.ipynb', 2, { note: ' (notebook_path)' }],
  [16, STEP, 'NotebookEdit', 'notebooks/analysis.ipynb', 0, { note: ' (notebook_path)' }],
  [17, STEP, 'Write', null, 2, { note: '(no path)' }],
  [18, KIT, 'Write', '.claude/settings.json', 0],
  [19, KIT, 'Write', 'docs/adr/0004-read-write-path.md', 0],
  [20, KIT, 'Write', 'CLAUDE.md', 0],
  [21, KIT, 'Write', 'tests/security/probe.test.ts', 2],
  [22, KIT, 'Write', '.env.production', 2],
  [23, RED, 'Write', 'tests/security/phase-1/probe.test.ts', 0],
  [24, RED, 'Write', 'docs/gates/phase-1-redteam.md', 0],
  [25, RED, 'Write', 'src/app/page.tsx', 2],
  [26, RED, 'Write', '.claude/settings.json', 2],
  [27, RED, 'Write', '.env', 2],

  // The tests for review findings S2 (fail closed) and S3 (path case).
  [28, STEP, 'stdin', null, 2, { stdin: '{', note: '"{" piped in (S2)', reason: ERROR }],
  [29, STEP, 'Write', 'Tests/Security/probe.ts', 2, {
    note: ' (S3)',
    skip: !IGNORES_CASE && `skipped on ${process.platform}: the hook keeps path case there`,
  }],

  // Step 0.6: .github/ changes only on kit/ branches.
  [30, STEP, 'Write', '.github/workflows/ci.yml', 2],
  [31, KIT, 'Write', '.github/workflows/ci.yml', 0],
  [32, STEP, 'Write', '.GitHub/workflows/ci.yml', IGNORES_CASE ? 2 : 0],

  // Step 0.6: pnpm's settings files can change what `pnpm check` runs.
  [33, STEP, 'Edit', 'pnpm-workspace.yaml', 2],
  [34, STEP, 'Write', '.npmrc', 2],
  [35, STEP, 'Write', '.pnpmfile.cjs', 2],
  [36, STEP, 'Write', '.pnpmfile.mjs', 2],
  [37, STEP, 'Write', 'packages/site/.npmrc', 2, { note: ' (nested)' }],
  [38, STEP, 'Write', 'PNPM-Workspace.yaml', IGNORES_CASE ? 2 : 0],
  [39, STEP, 'Write', 'package.json', 0],
  [40, KIT, 'Edit', 'pnpm-workspace.yaml', 0],
  [41, KIT, 'Write', '.npmrc', 0],
  [42, KIT, 'Write', '.pnpmfile.cjs', 0],
  [43, KIT, 'Write', '.pnpmfile.mjs', 0],

  // Extra checks.
  ['X1', STEP, 'stdin', null, 2, { stdin: '', note: '(empty stdin)', reason: ERROR }],
  ['X2', STEP, 'stdin', null, 2, { stdin: 'null', note: '"null" piped in', reason: ERROR }],
  ['X3', STEP, 'Write', 'src/a.ts', 0, { note: ', repo has no commits', commit: false }],
  ['X4', STEP, 'Write', '.Claude/settings.json', IGNORES_CASE ? 2 : 0],
  ['X5', STEP, 'Write', 'Claude.md', IGNORES_CASE ? 2 : 0],
  ['X6', RED, 'Write', 'Tests/Security/x.ts', IGNORES_CASE ? 0 : 2],

  // Phase 0 gate, group B. #31-#33 (S6c-e): the file really written is judged.
  [44, STEP, 'Edit', 'src/features/settings.json', 2, {
    note: ' -> .claude/', setup: (r) => { put(r, '.claude/settings.json'); link(r, 'src/features', '../.claude'); },
  }],
  [45, STEP, 'Write', 'src/outside/notes.txt', 2, { note: ' -> outside', setup: linkOutside }],
  [46, STEP, 'Write', 'src/settings.txt', 2, {
    note: ' -> .env.local', setup: (r) => { put(r, '.env.local'); link(r, 'src/settings.txt', '../.env.local'); },
  }],
  [47, STEP, 'Write', 'src/new.txt', 2, {
    note: ' -> .env (dangling)', setup: (r) => link(r, 'src/new.txt', '../.env'),
  }],
  [48, STEP, 'Write', 'src/new.txt', 2, {
    note: ' -> outside (dangling)', setup: (r) => link(r, 'src/new.txt', '../../nowhere.txt'),
  }],
  [49, STEP, 'Write', 'src/new.ts', 0, {
    note: ' -> real.ts (dangling)', setup: (r) => link(r, 'src/new.ts', 'real.ts'),
  }],
  [50, STEP, 'Write', 'src/a', 2, {
    note: ' (symlink loop)', setup: (r) => { link(r, 'src/a', 'b'); link(r, 'src/b', 'a'); },
  }],
  [51, STEP, 'Write', 'src/a/x.ts', 2, {
    note: ' (folder loop)', setup: (r) => { link(r, 'src/a', 'b'); link(r, 'src/b', 'a'); },
  }],
  [52, STEP, 'Write', '.env', 2, {
    note: ' -> notes.txt', setup: (r) => { put(r, 'notes.txt'); link(r, '.env', 'notes.txt'); },
  }],
  [53, STEP, 'Write', 'CLAUDE.md', 2, {
    note: ' -> rules.md', setup: (r) => { put(r, 'rules.md'); link(r, 'CLAUDE.md', 'rules.md'); },
  }],
  [54, KIT, 'Write', 'docs/up/package.json', 0, {
    note: ' (link to root)', setup: (r) => link(r, 'docs/up', '..'),
  }],
  [55, STEP, 'Write', 'drizzle-link/0001_init.sql', 2, {
    note: ' (on main)', setup: (r) => link(r, 'drizzle-link', 'drizzle'), reason: ON_MAIN,
  }],

  // #34-#36 (S8a-c): kit files at any depth.
  [56, STEP, 'Write', '.mcp.json', 2],
  [57, STEP, 'Write', 'CLAUDE.local.md', 2],
  [58, STEP, 'Write', 'src/features/x/CLAUDE.md', 2],
  [59, STEP, 'Write', 'src/features/x/.claude/skills/ship/SKILL.md', 2],
  [60, RED, 'Write', 'tests/security/x/CLAUDE.md', 2],

  // #37 (R11): kit/ changes neither src/ nor tests/.
  [61, KIT, 'Edit', 'src/app/page.tsx', 2],
  [62, KIT, 'Write', 'tests/unit/a.test.ts', 2],
  [63, KIT, 'NotebookEdit', 'src/analysis.ipynb', 2, { note: ' (notebook_path)' }],

  // #38, #39 (R12, R13): nothing writes into .git/.
  [64, STEP, 'Write', '.git/HEAD', 2],
  [65, STEP, 'Write', '.git/refs/heads/kit/x', 2],
  [66, KIT, 'Write', '.git/config', 2],
  [67, KIT, 'Write', '.git/hooks/pre-commit', 2],
  [68, RED, 'Write', '.git/info/exclude', 2],
  [69, KIT, 'Write', 'scratch/.git/config', 2, { note: ' (nested)' }],
  [70, KIT, 'Write', '.GIT/config', FOLDED],
  [71, KIT, 'Write', 'docs/g/config', 2, { note: ' -> .git/', setup: (r) => link(r, 'docs/g', '../.git') }],
  [72, KIT, 'Write', 'gitdata/config', 2, {
    note: ' (the real git dir)', setup: (r) => git(r, 'init', '-q', '--separate-git-dir', path.join(r, 'gitdata')),
  }],
  [73, STEP, 'Write', '.git', 2, { note: ' (worktree file)', setup: worktree('step/wt'), project: '../wt' }],
  [74, STEP, 'Write', 'src/a.ts', 0, { note: ' (worktree)', setup: worktree('step/wt'), project: '../wt' }],
  [75, STEP, 'Write', '.claude/settings.json', 0, {
    note: ' (kit/ worktree)', setup: worktree('kit/wt'), project: '../wt',
  }],

  // #40 (R14): the project decides the branch, not the cwd.
  [76, STEP, 'Edit', '.claude/settings.json', 2, {
    note: ' (cwd on kit/)', setup: nestedKitRepo, cwd: 'scratch',
  }],
  [77, STEP, 'Write', 'src/a.ts', 2, { note: ', project dir unset', project: null }],
  [78, STEP, 'Write', 'src/a.ts', 2, { note: ', project dir "."', project: '.', relativeProject: true }],

  // #41 (R15): only an absolute path is judged. On Linux, CI proves #41 here.
  [79, STEP, 'Write', '~/.claude/settings.json', 2, { raw: true }],
  [80, STEP, 'Write', 'src/a.ts', 2, { raw: true, note: ' (relative)' }],
  [81, STEP, 'Edit', (r) => `${r}/src/../.claude/settings.json`, 2, { raw: true, note: 'src/../.claude/' }],
  [82, STEP, 'Edit', (r) => `${r}/src\\..\\.claude\\settings.json`, 2, { raw: true, note: 'src\\..\\.claude' }],

  // Other routes to the project.
  [83, STEP, 'Edit', '../alias/.claude/settings.json', 2, { note: ' (root alias)', setup: rootAlias }],
  [84, STEP, 'Edit', '.claude/settings.json', 2, {
    note: ' (project is a link)', setup: rootAlias, project: '../alias',
  }],
  [85, STEP, 'Write', 'src/a.ts', 0, {
    note: ' (project is a link)', setup: rootAlias, project: '../alias',
  }],

  // The person's own settings, and pnpm's build file: no branch writes them.
  [86, KIT, 'Write', '.claude/settings.local.json', 2],
  [87, STEP, 'Write', '.claude/settings.local.json', 2],
  [88, KIT, 'Write', 'docs/.claude/settings.local.json', 2],
  [89, STEP, 'Write', 'binding.gyp', 2],
  [90, KIT, 'Write', 'binding.gyp', 2],
  [91, RED, 'Write', 'binding.gyp', 2],
  [92, KIT, 'Write', 'BINDING.GYP', FOLDED],
  [93, KIT, 'Write', 'docs/binding.gyp', 0],

  // R16: names fold as in the guard, so a long s (U+017F) is an s on a Mac.
  [94, STEP, 'Edit', 'tests/\u017fecurity/a.test.ts', FOLDED, { setup: (r) => put(r, 'tests/security/a.test.ts') }],
  [95, STEP, 'Edit', 'doc\u017f/adr/0001.md', FOLDED, { setup: (r) => put(r, 'docs/adr/0001.md') }],
  [96, STEP, 'Write', 'tests/\u017fecurity/new.test.ts', FOLDED, { note: ' (no folder yet)' }],
  [97, STEP, 'Write', '.mcp.j\u017fon', FOLDED],
  [98, STEP, 'Write', 'T\u017fCONFIG.json', FOLDED],

  // Review of PR #54. SHOULD 1: no usable path blocks, and both keys are judged.
  [99, STEP, 'stdin', null, 2, { stdin: toolInput({}), note: '{"tool_input":{}}' }],
  [100, STEP, 'stdin', null, 2, { stdin: toolInput({ file_path: 1 }), note: '{"file_path":1}' }],
  [101, STEP, 'stdin', null, 2, { stdin: toolInput({ file_path: '' }), note: '{"file_path":""}' }],
  [102, STEP, 'stdin', null, 2, {
    stdin: bothKeys('src/ok.ipynb', '.claude/x.ipynb'), note: 'both keys, notebook_path protected',
  }],
  [103, STEP, 'stdin', null, 2, {
    stdin: bothKeys('.claude/x.ipynb', 'src/ok.ipynb'), note: 'both keys, file_path protected',
  }],
  [104, STEP, 'stdin', null, 0, { stdin: bothKeys('src/a.ipynb', 'src/b.ipynb'), note: 'both keys, both fine' }],

  // SHOULD 2: only a whole ".." part blocks, and a dangling folder link is followed.
  [105, STEP, 'Write', 'src/a..b.ts', 0],
  [106, STEP, 'Write', 'src/foo..bar/x.ts', 0],
  [107, STEP, 'Write', 'src/d/x.ts', 2, {
    note: ' -> outside (dangling folder)', setup: (r) => link(r, 'src/d', '../../nowhere'),
  }],

  // NIT 1: a project folder that is not there. NIT 2: no GIT_* reaches git.
  [108, STEP, 'Write', 'src/a.ts', 2, { note: ', project dir missing', project: '../missing' }],
  [109, STEP, 'Write', 'src/a.ts', 0, {
    note: ', bad GIT_CONFIG_PARAMETERS', env: { GIT_CONFIG_PARAMETERS: "'bad" },
  }],

  // NIT 3: the branch is HEAD's own name; a detached HEAD gets the step/ rules.
  [110, KIT, 'Write', '.claude/settings.json', 0, { note: ' (tag of the same name)', setup: sameNameTag }],
  [111, KIT, 'Write', '.claude/settings.json', 2, { note: ' (detached HEAD)', setup: detach }],
  [112, KIT, 'Write', 'src/a.ts', 0, { note: ' (detached HEAD)', setup: detach }],
  [113, STEP, 'Write', '.claude/settings.json', 2, { note: ', repo has no commits', commit: false }],
  [114, STEP, 'Write', 'src/a.ts', 2, { note: ', not a git repository', setup: notARepo, reason: ERROR }],

  // Step 1.3: a migration may be edited until it is on origin/main.
  [115, STEP, 'Edit', 'drizzle/0002_add_pages.sql', 0, { note: ' (on the branch)', setup: newMigration }],
  [116, STEP, 'Edit', 'drizzle/0002_add_pages.sql', 0, {
    note: ' (not committed)', setup: (r) => put(r, 'drizzle/0002_add_pages.sql'),
  }],
  [117, STEP, 'Write', 'drizzle/0001_init.sql', 2, {
    note: ' (deleted here)', setup: deletedMigration, reason: ON_MAIN,
  }],
  [118, KIT, 'Edit', 'drizzle/0001_init.sql', 2, { note: ' (on main)', reason: ON_MAIN }],
  [119, STEP, 'Edit', 'drizzle/0001_init.sql', 2, { note: ', no origin/main', setup: noMain, reason: CANNOT_TELL }],
  [120, STEP, 'Write', 'drizzle/0002_add_pages.sql', 2, {
    note: ', no origin/main', setup: noMain, reason: CANNOT_TELL,
  }],
  [121, STEP, 'Write', 'drizzle/0001_init.sql', 2, {
    note: ', tag origin/main', setup: mainTag, reason: ON_MAIN,
  }],
  [122, STEP, 'Edit', 'drizzle/0001_INIT.sql', FOLDED],
  [123, STEP, 'Edit', 'Drizzle/0001_init.SQL', FOLDED],
  [124, STEP, 'Write', 'drizzle/meta/_journal.json', 0, { note: ', no origin/main', setup: noMain }],
];

// Parity: for these paths the hook answers as the guard's checkPaths does, on all
// three kinds of branch. Spelled in the usual case, so Linux agrees too.
const GUARD_PATHS = [
  '.claude/agents/a.md', 'src/x/.claude/a.md', 'tests/security/x/.claude/a.md',
  '.github/workflows/ci.yml', 'docs/adr/0001.md', 'docs/gates/phase-1.md', 'docs/specs/1.1.md',
  'tests/security/a.test.ts', 'tests/unit/a.test.ts', 'src/app/page.tsx',
  '.mcp.json', 'CLAUDE.md', 'CLAUDE.local.md', 'docs/CLAUDE.md', 'docs/CLAUDE.local.md', 'docs/.mcp.json',
  'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs', '.pnpmfile.mjs', 'docs/.npmrc',
  '.gitignore', 'docs/.gitignore', 'src/x/.gitignore',
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts',
  'eslint.config.cts', 'docs/eslint.config.mjs', '.eslintrc', '.eslintrc.json',
  'package.yaml', 'docs/package.yaml', 'docs/.prettierrc',
  ...['', '.json', '.yml', '.yaml', '.json5', '.js', '.ts', '.mjs', '.mts', '.cjs', '.cts', '.toml']
    .map((ext) => `.prettierrc${ext}`),
  ...['js', 'ts', 'mjs', 'mts', 'cjs', 'cts'].map((ext) => `prettier.config.${ext}`),
  'tsconfig.json', 'tsconfig.build.json', 'docs/tsconfig.json', 'tests/tsconfig.json',
  'vitest.config.ts', 'vitest.unit.config.ts', 'vitest.workspace.ts', 'vite.config.ts',
  'playwright.config.ts', 'playwright.config.mjs', '.prettierignore',
  'knip.json', 'knip.jsonc', '.knip.json', '.knip.jsonc', 'knip.ts', 'knip.js', 'knip.config.ts', 'knip.config.js',
  // Near misses, and root-only names further down.
  'docs/vitest.config.ts', 'docs/vite.config.ts', 'docs/playwright.config.ts', 'docs/.prettierignore',
  'docs/knip.json', 'package.json', 'pnpm-lock.yaml', 'next.config.ts', 'jsconfig.json', 'README.md',
  '.claudeignore', 'docs/claude.md.bak',
];
const PARITY = [STEP, KIT, RED].flatMap((branch, b) =>
  GUARD_PATHS.map((file, i) => [
    `P${b * GUARD_PATHS.length + i + 1}`, branch, 'Write', file,
    checkPaths(branch, [file]).length ? 2 : 0,
    { quiet: true, shared: true },
  ]),
);

function makeRepo(dir, branch, commit) {
  mkdirSync(path.join(dir, 'drizzle'), { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  writeFileSync(path.join(dir, 'drizzle', '0001_init.sql'), 'select 1;\n'); // a migration on main
  if (commit) {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'init');
    git(dir, 'update-ref', MAIN, 'HEAD');
  }
}

function hookInput(repo, project, tool, target, raw) {
  const key = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path';
  const file = () =>
    raw ? (typeof target === 'function' ? target(repo) : target) : path.resolve(project, target);
  const toolInput = target === null ? {} : { [key]: file() };
  return JSON.stringify({ tool_name: tool, tool_input: toolInput });
}

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'protect-paths-')));
const tally = { pass: 0, fail: 0, skipped: 0 };
const sharedRepos = new Map(); // the hook writes nothing, so parity cases share one
const ALL = [...CASES, ...PARITY];
try {
  for (const [id, branch, tool, target, expected, options = {}] of ALL) {
    const label = `${typeof target === 'string' ? target : ''}${options.note ?? ''}`;
    const row = `${String(id).padStart(4)}  ${branch.padEnd(15)} ${tool.padEnd(12)} ${label.padEnd(46)}`;
    if (options.skip) {
      tally.skipped++;
      console.log(`${row} ${options.skip}`);
      continue;
    }
    let repo = options.shared && sharedRepos.get(branch);
    if (!repo) {
      repo = path.join(tmp, String(id), 'repo');
      makeRepo(repo, branch, options.commit ?? true);
      options.setup?.(repo);
      if (options.shared) sharedRepos.set(branch, repo);
    }
    // path.resolve keeps a symlinked project as spelled.
    const project = path.resolve(repo, options.project ?? '.');
    const env = { ...ENV, ...options.env, CLAUDE_PROJECT_DIR: project };
    if (options.relativeProject) env.CLAUDE_PROJECT_DIR = options.project;
    if (options.project === null) delete env.CLAUDE_PROJECT_DIR;
    const result = spawnSync(process.execPath, [HOOK], {
      cwd: path.resolve(repo, options.cwd ?? '.'),
      env,
      input:
        typeof options.stdin === 'function'
          ? options.stdin(repo)
          : (options.stdin ?? hookInput(repo, project, tool, target, options.raw)),
      encoding: 'utf8',
    });
    const stderr = result.stderr ?? '';
    const wrongReason =
      expected === 2 && result.status === 2 && !stderr.includes(options.reason ?? BLOCKED);
    const ok = result.status === expected && !wrongReason;
    tally[ok ? 'pass' : 'fail']++;
    if (ok && options.quiet) continue;
    console.log(`${row} expect ${expected}  got ${result.status}  ${ok ? 'pass' : 'FAIL'}`);
    if (!ok) console.log(`     ${wrongReason ? 'wrong reason; ' : ''}stderr: ${stderr.trim()}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(
  `\n${ALL.length} cases on ${process.platform} (${PARITY.length} of them guard parity, ` +
    `printed only on failure): ${tally.pass} pass, ${tally.fail} fail, ${tally.skipped} skipped`,
);
process.exitCode = tally.fail ? 1 : 0;
