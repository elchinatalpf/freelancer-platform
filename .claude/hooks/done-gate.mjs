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
