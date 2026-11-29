// vercel.json: Vercel's install must stop unless it runs the Node and pnpm that
// package.json pins (docs/specs/0.7.md). This runs the real command in a shell,
// with stand-ins for node and pnpm, so nothing is installed.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import packageJson from "../../package.json";
import vercelConfig from "../../vercel.json";

// The expected versions come from package.json, so the two cannot drift.
const PNPM = packageJson.packageManager.replace(/^pnpm@/, "");
const NODE_MAJOR = Number(/^>=(\d+) /.exec(packageJson.engines.node)?.[1]);
const NODE = `v${NODE_MAJOR}.0.0`;

let bin: string;

function addCommand(name: string, script: string) {
  writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, {
    mode: 0o755,
  });
}

beforeAll(() => {
  bin = mkdtempSync(path.join(tmpdir(), "vercel-install-"));
  addCommand("node", 'echo "$FAKE_NODE"');
  addCommand(
    "pnpm",
    `if [ "$1" = --version ]; then echo "$FAKE_PNPM"
else echo "pnpm ran: $*"; exit "$FAKE_INSTALL_STATUS"; fi`,
  );
});

afterAll(() => rmSync(bin, { recursive: true, force: true }));

function install({ node = NODE, pnpm = PNPM, installStatus = 0 } = {}) {
  return spawnSync("/bin/sh", ["-c", vercelConfig.installCommand], {
    encoding: "utf8",
    env: {
      ...process.env,
      // The stand-ins only, so the real pnpm can never run.
      PATH: bin,
      FAKE_NODE: node,
      FAKE_PNPM: pnpm,
      FAKE_INSTALL_STATUS: String(installStatus),
    },
  });
}

describe("vercel.json", () => {
  it("holds nothing but installCommand", () => {
    expect(Object.keys(vercelConfig)).toStrictEqual(["installCommand"]);
  });

  it("fits Vercel's limit of 256 characters", () => {
    expect(vercelConfig.installCommand.length).toBeLessThanOrEqual(256);
  });

  it("reads one Node major and one exact pnpm version from package.json", () => {
    expect(packageJson.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(packageJson.engines.node).toBe(`>=${NODE_MAJOR} <${NODE_MAJOR + 1}`);
  });

  it("prints both versions, then runs a frozen install", () => {
    const result = install();

    expect(result.stdout).toBe(
      `${NODE}\n${PNPM}\npnpm ran: install --frozen-lockfile\n`,
    );
    expect(result.status).toBe(0);
  });

  it.each([`v${NODE_MAJOR - 1}.9.0`, `v${NODE_MAJOR + 1}.0.0`])(
    "stops before installing on Node %s",
    (node) => {
      const result = install({ node });

      expect(result.stdout).toBe(`${node}\n${PNPM}\n`);
      expect(result.status).toBe(1);
    },
  );

  it.each(["10.33.0", `${PNPM}-rc.0`, `${PNPM}1`])(
    "stops before installing on pnpm %s",
    (pnpm) => {
      const result = install({ pnpm });

      expect(result.stdout).toBe(`${NODE}\n${pnpm}\n`);
      expect(result.status).toBe(1);
    },
  );

  it("fails when the install fails", () => {
    expect(install({ installStatus: 1 }).status).toBe(1);
  });
});
