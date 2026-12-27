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
