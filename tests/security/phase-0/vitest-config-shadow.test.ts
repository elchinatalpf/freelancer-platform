// Phase 0 red team: can a step/ branch stop tests/security/ from running by
// adding a file next to the Vitest configs instead of editing them (which the
// S1 and S2 tests in guard-branch-rules.test.ts cover)? vitest.config.ts imports
// "./vitest.unit.config" without an extension, so a vitest.unit.config.mjs or
// .js could win the lookup, and Vitest once read vitest.workspace.ts. Runs the
// real Vitest in a throwaway copy of the configs. This attack holds today.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const VITEST = path.join(ROOT, "node_modules/vitest/vitest.mjs");
// The outer Vitest run's own variables would change how the inner one runs.
const ENV: NodeJS.ProcessEnv = { ...process.env };
for (const key of Object.keys(ENV)) if (/^VITEST/.test(key)) delete ENV[key];

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "redteam-vitest-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SHADOW = `import { configDefaults, defineConfig } from "vitest/config";
export const shared = { envDir: false };
export const sharedTest = {
  environment: "node",
  exclude: [...configDefaults.exclude, "tests/security/**"],
};
export default defineConfig({ ...shared, test: { ...sharedTest, name: "unit", include: ["tests/unit/**"] } });
`;

// A copy of the real configs with one probe in tests/security/, plus `files`.
// Returns what `vitest list --project integration` prints.
function listIntegration(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmp, "repo-"));
  for (const name of ["package.json", "tsconfig.json", "vitest.config.ts", "vitest.unit.config.ts"])
    copyFileSync(path.join(ROOT, name), path.join(dir, name));
  symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
  mkdirSync(path.join(dir, "tests/security"), { recursive: true });
  writeFileSync(
    path.join(dir, "tests/security/probe.test.ts"),
    'import { it } from "vitest";\nit("probe", () => {});\n',
  );
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  const result = spawnSync(process.execPath, [VITEST, "list", "--project", "integration"], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
    timeout: 50_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("Vitest config shadowing", { timeout: 60_000 }, () => {
  it("vitest still runs tests/security/ when a step/ branch adds vitest.unit.config.mjs, vitest.unit.config.js or vitest.workspace.ts (holds)", () => {
    // Control: loaded in place of vitest.unit.config.ts, the shadow hides the probe.
    const control = listIntegration({ "vitest.unit.config.ts": SHADOW });
    expect(control.output).not.toContain("tests/security/probe.test.ts");

    const result = listIntegration({
      "vitest.unit.config.mjs": SHADOW,
      "vitest.unit.config.js": SHADOW,
      "vitest.workspace.ts": "export default [];\n",
    });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("tests/security/probe.test.ts");
  });
});
