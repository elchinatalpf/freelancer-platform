// ADR 1: only code in src/server/ may import the database client, and files in
// tests/setup/ may import "pg" itself (tests 43 and 48 of docs/specs/1.4.md).
// This runs the real eslint.config.mjs, so weakening the rule there fails the
// test.
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// Listed here rather than imported from the ESLint config, so that removing a
// name from the config cannot also remove it from the test.
const DATABASE_CLIENTS = [
  "@neondatabase/serverless",
  "drizzle-orm",
  "drizzle-orm/neon-serverless",
  "pg",
  "postgres",
];

const eslint = new ESLint();

async function lint(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  // A file that did not parse reports no rule at all, which would look allowed.
  expect(result.fatalErrorCount).toBe(0);
  return result.messages.map((message) => message.ruleId);
}

function lintImport(source: string, filePath: string) {
  const code = `import * as client from "${source}";\nexport { client };\n`;
  return lint(code, filePath);
}

// The first lint loads every plugin in the config, which can pass Vitest's
// default 5 seconds on a cold machine.
describe("database client boundary", { timeout: 30_000 }, () => {
  it.each(DATABASE_CLIENTS)("rejects %s outside src/server/", async (name) => {
    expect(await lintImport(name, "src/features/x/a.ts")).toContain(
      "no-restricted-imports",
    );
  });

  it.each(DATABASE_CLIENTS)("allows %s inside src/server/", async (name) => {
    expect(await lintImport(name, "src/server/db.ts")).not.toContain(
      "no-restricted-imports",
    );
  });

  it('48: allows "pg" in tests/setup/', async () => {
    expect(await lintImport("pg", "tests/setup/a.ts")).toEqual([]);
  });

  it.each([
    ...DATABASE_CLIENTS.filter((name) => name !== "pg"),
    "pg/lib/client",
  ])("48: rejects %s in tests/setup/", async (name) => {
    expect(await lintImport(name, "tests/setup/a.ts")).toContain(
      "no-restricted-imports",
    );
  });

  it('48: rejects import("pg") in tests/setup/', async () => {
    const code = 'export const client = () => import("pg");\n';

    expect(await lint(code, "tests/setup/a.ts")).toContain(
      "no-restricted-syntax",
    );
  });

  it.each([
    "tests/integration/a.ts",
    "tests/e2e/a.ts",
    "tests/unit/a.ts",
    "src/features/x/a.ts",
    "src/app/a.ts",
  ])('48: rejects "pg" in %s', async (file) => {
    expect(await lintImport("pg", file)).toContain("no-restricted-imports");
  });
});
