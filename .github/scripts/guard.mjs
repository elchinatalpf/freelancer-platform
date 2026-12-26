// CI's guard: may this kind of branch change these files, and are the pinned
// scripts still the pinned ones? protect-paths.mjs sees only Claude Code's file
// edits, so this is the backstop for shell commands (PR #2, finding S4).
//
// step/ may not change .github/, docs/adr/, tests/security/, a .claude/ folder,
// CLAUDE.md, CLAUDE.local.md, .mcp.json, pnpm's settings files, or what decides
// what the checks cover:
// - at any depth: ESLint and Prettier configs, package.yaml, tsconfig files and
//   .gitignore;
// - at the root: Vitest, Vite, Playwright and knip configs, and .prettierignore;
// - in any package.json: the prettier, knip, eslintConfig, packageManager,
//   devEngines and engines keys.
// No branch may add a symlink, a submodule, an install script, a script named
// __proto__, constructor or prototype, or a root binding.gyp, or change, rename
// or delete a drizzle/*.sql that is on main, or its entry in Drizzle's journal.
//
// A pull request runs its own copy of this file, so it catches slips, not a
// deliberate rewrite: read the whole diff of any PR that touches .github/.
// Plain Node, no dependencies. Run it from the repository root.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Quoted, a branch or file name cannot start a log line of its own, which GitHub
// Actions could read as a command.
const quote = (text) => JSON.stringify(text);

// A Mac ignores case by a wider rule than toLowerCase(): \u017f is "s" to it.
const fold = (name) => name.normalize("NFC").toUpperCase().toLowerCase();

// The folder's own name counts too: a symlink or submodule shows up as that.
const within = (file, folder) =>
  file === folder || file.startsWith(`${folder}/`);

const STEP_FOLDERS = [".github", "docs/adr", "tests/security"];
// These names count at any depth.
const STEP_NAMES = [
  ".mcp.json",
  "claude.local.md",
  "claude.md",
  // pnpm reads these, and each can change what a script runs, so that a failing
  // `pnpm check` exits 0.
  "pnpm-workspace.yaml",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
];
// The files that decide what the checks cover, matched after fold(). These count
// at any depth: a tool reads them from other folders (for ESLint, once it is at
// 10). The Prettier names are 3.10.1's CONFIG_FILES.
const CONFIG_NAMES = [
  /^\.gitignore$/, // Prettier and knip skip what it lists
  /^eslint\.config\.[cm]?[jt]s$/,
  /^\.eslintrc/,
  /^package\.yaml$/,
  /^\.prettierrc(\.(json5?|ya?ml|toml|[cm]?[jt]s))?$/,
  /^prettier\.config\.[cm]?[jt]s$/,
  /^tsconfig(\.[^/]*)?\.json$/,
];
// These are read from the root only, so only the root one counts. The knip names
// are 6.48.0's KNIP_CONFIG_LOCATIONS.
const ROOT_CONFIGS = [
  /^(vitest|vite\.config)\.[^/]*$/,
  /^playwright\.config\.[^/]*$/,
  /^\.prettierignore$/,
  /^(\.?knip\.jsonc?|knip(\.config)?\.[jt]s)$/,
];
const KIT_FOLDERS = ["src", "tests"];
const REDTEAM_PREFIXES = ["docs/gates/", "tests/security/"];

// A file Claude Code or pnpm obeys wherever it lies. Claude Code reads nested
// .claude/ folders too.
const isKitFile = (folded) =>
  folded.split("/").includes(".claude") ||
  STEP_NAMES.includes(path.posix.basename(folded));

const isConfig = (folded) =>
  CONFIG_NAMES.some((name) => name.test(path.posix.basename(folded))) ||
  ROOT_CONFIGS.some((name) => name.test(folded));

// Per branch prefix: is this path forbidden? Deny rules ignore case, since on a
// Mac Tests/Security/ is tests/security/. The redteam/ allowlist keeps exact
// case, so a near miss fails.
const FORBIDDEN = {
  "step/": (file) => {
    const folded = fold(file);
    return (
      STEP_FOLDERS.some((folder) => within(folded, folder)) ||
      isKitFile(folded) ||
      isConfig(folded)
    );
  },
  "redteam/": (file) =>
    !REDTEAM_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
    isKitFile(fold(file)),
  "kit/": (file) => KIT_FOLDERS.some((folder) => within(fold(file), folder)),
};

// One message per violation.
export function checkPaths(branch, paths) {
  const kind = Object.keys(FORBIDDEN).find((key) => branch.startsWith(key));
  if (!kind)
    return [
      `Branch ${quote(branch)} has no rules. Name it step/, redteam/ or kit/.`,
    ];
  return paths
    .filter(FORBIDDEN[kind])
    .map((file) => `${kind} branches may not change ${quote(file)}.`);
}

// A symlink or submodule stands for files the path rules never see.
const LINK_MODES = { 120000: "symlink", 160000: "submodule" };

// One message per symlink or submodule added or changed, on every branch. `mode`
// is the path's new git mode.
export function checkModes(entries) {
  return entries
    .filter(({ mode }) => Object.hasOwn(LINK_MODES, mode))
    .map(
      ({ path: file, mode }) =>
        `No branch may add or change a ${LINK_MODES[mode]}: ${quote(file)}.`,
    );
}

// One message per migration on the base branch that the pull request changes,
// renames or deletes, on every branch. It may have run on Neon already, and a
// change to it would never reach that database. `oldMode` is the path's git mode
// on the base, all zeros when it is not there. A rename lists the old path.
export function checkMigrations(entries) {
  return entries
    .filter(({ path: file, oldMode }) => {
      const folded = fold(file);
      return (
        folded.startsWith("drizzle/") &&
        folded.endsWith(".sql") &&
        !/^0+$/.test(oldMode)
      );
    })
    .map(
      ({ path: file }) =>
        `The migration ${quote(file)} is on main, so it stays as it is. Write a new migration.`,
    );
}

// The keys of a package.json that configure a tool the pinned scripts run, or
// choose the pnpm and Node that run them.
const TOOL_KEYS = [
  "prettier",
  "knip",
  "eslintConfig",
  "packageManager",
  "devEngines",
  "engines",
];

// One message per such key that a change to a package.json adds, changes or
// removes. null stands for no file.
export function checkToolKeys(base, head) {
  const [before, after] = [base, head].map(
    (text) => (text === null ? null : JSON.parse(text)) ?? {},
  );
  const value = (json, key) =>
    Object.hasOwn(json, key) ? JSON.stringify(json[key]) : undefined;
  return TOOL_KEYS.filter(
    (key) => value(before, key) !== value(after, key),
  ).map(
    (key) =>
      `step/ branches may not add, change or remove the ${quote(key)} key.`,
  );
}

// pnpm runs the root package's own install scripts on every install, in each CI
// job and before `pnpm check`, so one could rewrite what the guard has just read.
const INSTALL_SCRIPTS = new Set(
  [
    "pnpm:devPreinstall",
    "preinstall",
    "install",
    "postinstall",
    "prepare",
  ].flatMap((name) => [name, `pre${name}`, `post${name}`]),
);

// The names prototype pollution goes through. No real script needs one, so
// none may be in `scripts`.
const PROPERTY_NAMES = ["__proto__", "constructor", "prototype"];

// One message per violation: every line in .github/check-script.txt must match
// package.json, `check` and each script it calls with `pnpm <script>` must have
// a line, no pinned script may have a pre or post script, and there may be no
// install script and no script named in PROPERTY_NAMES.
export function checkScripts(packageJson, pinned) {
  const errors = [];
  const pins = new Map();
  for (const line of pinned.split(/\r?\n/).filter(Boolean)) {
    const colon = line.indexOf(": "); // the first: format:check holds a colon
    const name = line.slice(0, colon);
    if (colon < 1)
      errors.push(
        `.github/check-script.txt has a line without "name: command": ${quote(line)}.`,
      );
    else if (pins.has(name))
      errors.push(
        `Script ${quote(name)} is pinned twice in .github/check-script.txt.`,
      );
    else pins.set(name, line.slice(colon + 2));
  }

  const scripts = JSON.parse(packageJson).scripts ?? {};
  const calls = String(scripts.check).matchAll(/\bpnpm\s+([^\s&|;()<>]+)/g);
  const called = Array.from(calls, (m) => m[1]);
  for (const name of new Set(["check", ...called, ...pins.keys()])) {
    if (!Object.hasOwn(scripts, name))
      errors.push(`Script ${quote(name)} is missing from package.json.`);
    else if (!pins.has(name))
      errors.push(
        `Script ${quote(name)} is not pinned in .github/check-script.txt.`,
      );
    else if (scripts[name] !== pins.get(name))
      errors.push(
        `Script ${quote(name)} differs from .github/check-script.txt.`,
      );
  }
  // pnpm runs pre<name> and post<name> around a script, so either one would
  // change what a pinned script does without changing its line.
  for (const name of pins.keys())
    for (const hook of [`pre${name}`, `post${name}`])
      if (Object.hasOwn(scripts, hook))
        errors.push(
          `Script ${quote(hook)} would run with the pinned script ${quote(name)}. Remove it from package.json.`,
        );
  for (const name of INSTALL_SCRIPTS)
    if (Object.hasOwn(scripts, name))
      errors.push(
        `Script ${quote(name)} would run on every install. Remove it from package.json.`,
      );
  for (const name of PROPERTY_NAMES)
    if (Object.hasOwn(scripts, name))
      errors.push(
        `No script may be named ${quote(name)}. Remove it from package.json.`,
      );
  return errors;
}

// pnpm builds a root binding.gyp on install, as it runs an install script. Any
// case counts, since a Mac finds it. One message per such name in the root.
export function checkRootFiles(names) {
  return names
    .filter((name) => fold(name) === "binding.gyp")
    .map(
      (name) =>
        `A root ${quote(name)} would run a build on every install. Remove it.`,
    );
}

const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

// What the pull request would change on main: HEAD, GitHub's merge commit,
// against its first parent. So a branch that merged main lists only its own
// changes. Throws, and so fails the guard, whenever the list cannot be trusted.
function changedEntries(headSha) {
  const [, base, head, ...more] = git(
    "rev-list",
    "--parents",
    "--max-count=1",
    "HEAD",
  )
    .trim()
    .split(" ");
  if (!head || head !== headSha || more.length > 0)
    throw new Error(
      `HEAD is not the merge commit of the pull request's head ${quote(headSha)}.`,
    );
  // Per file: ":<old mode> <new mode> <old id> <new id> <status>", then its path.
  const fields = git(
    "diff",
    "--raw",
    "--no-abbrev",
    "--no-renames", // a rename lists the old path too
    "--ignore-submodules=none", // .gitmodules cannot hide one
    "-z", // names as they are, not quoted
    base,
    "HEAD",
  ).split("\0");
  fields.pop(); // every field ends in a NUL, so the last piece is empty
  if (fields.length === 0)
    throw new Error("git lists no changed file, so there is nothing to check.");
  const entries = [];
  for (let i = 0; i < fields.length; i += 2) {
    const meta = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) [A-Z]$/.exec(
      fields[i],
    );
    if (!meta || !fields[i + 1])
      throw new Error("git's list of changes cannot be read.");
    const [, oldMode, mode, oldId, id] = meta;
    entries.push({ path: fields[i + 1], mode, oldMode, oldId, id });
  }
  return entries;
}

// Only a regular file (mode 100...) has text; checkModes rejects links.
const text = (mode, id) =>
  mode.startsWith("100") ? git("cat-file", "blob", id) : null;

// Drizzle runs each migration whose `when` in this journal is newer than the last
// one it applied. So the entries on the base must stay, first and unchanged: a
// later `when` would run an old migration on Neon again. New entries go after.
function checkJournal(entries) {
  return entries
    .filter(({ path: file }) => fold(file) === "drizzle/meta/_journal.json")
    .flatMap(({ path: file, mode, oldMode, oldId, id }) => {
      try {
        const [before, after] = [text(oldMode, oldId), text(mode, id)].map(
          (json) =>
            (json === null ? [] : (JSON.parse(json).entries ?? [])).map(
              (entry) => JSON.stringify(entry),
            ),
        );
        return before.every((entry, i) => entry === after[i])
          ? []
          : [
              `${quote(file)} must keep the entries it has on main, first and unchanged.`,
            ];
      } catch {
        return [`${quote(file)} cannot be read.`];
      }
    });
}

// checkToolKeys for each changed package.json, at any depth.
function checkManifests(entries) {
  return entries
    .filter(
      ({ path: file }) => path.posix.basename(fold(file)) === "package.json",
    )
    .flatMap(({ path: file, mode, oldMode, oldId, id }) => {
      const [base, head] = [text(oldMode, oldId), text(mode, id)];
      try {
        return checkToolKeys(base, head).map((m) => `${quote(file)}: ${m}`);
      } catch {
        // Not the parser's message: it can quote lines of the file into the log.
        return [`${quote(file)} is not valid JSON.`];
      }
    });
}

function checkPullRequest() {
  const event = readFileSync(process.env.GITHUB_EVENT_PATH, "utf8");
  const { head } = JSON.parse(event).pull_request;
  const from = head.repo?.full_name;
  if (!from)
    return [
      "The pull request's head repository is missing, as for a deleted fork.",
    ];
  if (from !== process.env.GITHUB_REPOSITORY)
    return [
      `A pull request from another repository fails: its head is in ${quote(from)}.`,
    ];
  const entries = changedEntries(head.sha);
  const paths = entries.map((entry) => entry.path);
  return [
    ...checkPaths(head.ref, paths),
    ...checkModes(entries),
    ...checkMigrations(entries),
    ...checkJournal(entries),
    ...(head.ref.startsWith("step/") ? checkManifests(entries) : []),
  ];
}

// A pull request gets the branch rules; it and a push to main both get the pins
// and the root files.
function guard() {
  const event = process.env.GITHUB_EVENT_NAME;
  const errors = [];
  if (event === "pull_request") errors.push(...checkPullRequest());
  else if (event !== "push")
    errors.push(`The guard has no rules for the event ${quote(event)}.`);
  const pins = checkScripts(
    readFileSync("package.json", "utf8"),
    readFileSync(".github/check-script.txt", "utf8"),
  );
  return [...errors, ...pins, ...checkRootFiles(readdirSync("."))];
}

// Runs when executed, not when the tests import it. realpath, so that a
// symlinked path cannot turn the guard into a silent pass.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let errors;
  try {
    errors = guard();
  } catch (error) {
    errors = [error.message];
  }
  for (const message of errors) console.error(message);
  if (errors.length === 0) console.log("The guard passes.");
  process.exitCode = errors.length === 0 ? 0 : 1;
}
