// Stop hook: Claude may not finish while `pnpm check` fails on a branch with changes.
// Exit 2 sends Claude back to work with the reason. Claude Code lets Claude finish
// on any other exit code, so every error exits 2 too. It ends a loop after eight
// blocks in a row, and CI is the backstop after that.
//
// It judges the project in CLAUDE_PROJECT_DIR. On every stop, no settings file may
// turn the hooks off, and outside kit/ the tracked files in .claude/ must be as in
// HEAD. Before `pnpm check`, the scripts must match their pins. `pnpm check` runs
// the branch's own code, so it may not change the agent kit, git's settings and
// hooks, or the user's settings.
import { execFileSync, execSync, spawnSync } from 'node:child_process';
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

process.exitCode = 2; // until the gate says otherwise

const MAX_BUFFER = 256 * 1024 * 1024; // git lists every file in node_modules/
const USER_SETTINGS = path.join(homedir(), '.claude', 'settings.json');
// Without GIT_*, git answers for the repository in the project.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));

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
    const result = spawnSync(
      'git',
      [
        ...['-c', 'core.fsmonitor=', '-c', 'core.excludesFile=/dev/null'],
        ...[`--git-dir=${path.join(rules, '.git')}`, `--work-tree=${rules}`],
        ...['check-ignore', '--no-index', '-z', '--stdin'],
      ],
      {
        cwd: rules,
        env,
        input: untracked.map((file) => `${file}\0`).join(''),
        encoding: 'utf8',
        maxBuffer: MAX_BUFFER,
      },
    );
    if (result.status !== 0 && result.status !== 1)
      throw new Error(`git check-ignore failed: ${result.error ?? result.stderr}`);
    const hidden = new Set(pieces(result.stdout));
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
  } catch {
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
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

// Records what `file` holds, if it is there. Only a regular file is read: reading
// a pipe would hang the hook until its timeout, which lets Claude finish.
function record(files, file) {
  const stat = lstat(file);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    const target = statSync(file, { throwIfNoEntry: false });
    const content = target?.isFile() ? hash(file) : '';
    files.set(file, `link to ${readlinkSync(file)} ${content}`);
  } else {
    files.set(file, `${stat.mode} ${stat.isFile() ? hash(file) : ''}`);
  }
}

// record() for every file under `folder`. A link below it is recorded, not
// followed. The folder itself may not be a link: its files would go unseen.
function recordTree(files, folder) {
  const stat = lstat(folder);
  if (stat?.isSymbolicLink()) throw new Error(`${folder} is a symlink, so its files cannot be checked.`);
  if (!stat?.isDirectory()) return record(files, folder);
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) recordTree(files, file);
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

// The exit code: 0 lets Claude finish.
async function gate(input) {
  const again = input.stop_hook_active ? ' again' : '';
  const project = process.env.CLAUDE_PROJECT_DIR;
  if (!project || !path.isAbsolute(project)) throw new Error('CLAUDE_PROJECT_DIR is not an absolute path.');
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.fsmonitor=', ...args], {
      cwd: project,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: MAX_BUFFER,
    });
  // These look at what is there now, not at what changed during a run, so they
  // block on every stop until it is put right.
  const tampered = [
    ...settingsProblems(project),
    ...(currentBranch(git).startsWith('kit/') ? [] : kitProblems(git, project)),
  ];
  if (tampered.length > 0) {
    console.error(`pnpm check was not run${again}. Fix this or tell the user:\n${tampered.join('\n')}`);
    return 2;
  }
  if (!hasChanges(git)) return 0; // nothing changed: Claude was answering, not building

  // CI's own rules, from the guard beside this hook. Imported here, so that a
  // missing or broken guard blocks like any other error.
  const guard = await import(new URL('../../.github/scripts/guard.mjs', import.meta.url).href);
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
  let failure = null;
  try {
    execSync('pnpm check', { cwd: project, encoding: 'utf8', stdio: 'pipe', maxBuffer: 20 * 1024 * 1024 });
  } catch (err) {
    failure = `${err.stdout ?? ''}${err.stderr ?? ''}` || err.message;
  }
  const touched = differences(project, before, snapshot(project, gitDirs));

  if (touched.length > 0)
    console.error(
      `These files changed while pnpm check ran. Do not just stop again: tell the user.\n${touched.join('\n')}`,
    );
  if (failure !== null)
    console.error(`pnpm check failed${again}. Fix it before finishing. Last output:\n${failure.slice(-3000)}`);
  return touched.length === 0 && failure === null ? 0 : 2;
}

try {
  process.exitCode = await gate(JSON.parse(readFileSync(0, 'utf8')));
} catch (err) {
  console.error(`done-gate failed, so Claude may not finish yet: ${err?.message ?? err}`);
}
