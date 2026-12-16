// Phase 0 red team: ways around the ADR 1 lint rule (only src/server/ may
// import the database client). Each attack lints code with the real
// eslint.config.mjs, as tests/unit/db-client-boundary.test.ts does. A finding is
// a test that fails now and passes once the rule is fixed.
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint();

// The rules that report on `code` linted as `filePath`.
async function rulesFor(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  // A file that did not parse reports no rule at all, which would look allowed.
  expect(result.fatalErrorCount).toBe(0);
  return result.messages
    .filter((message) => message.severity === 2)
    .map((message) => message.ruleId);
}

// Any error counts: the fix may use another rule than no-restricted-imports.
async function expectRejected(code: string, filePath = "src/features/x/a.ts") {
  expect(await rulesFor(code, filePath), code).not.toEqual([]);
}

// The first lint loads every plugin in the config, which can pass Vitest's
// default 5 seconds on a cold machine.
describe("ADR 1 database client boundary", { timeout: 30_000 }, () => {
  it("eslint rejects a dynamic import() of the database client outside src/server/", async () => {
    await expectRejected('export const load = () => import("@neondatabase/serverless");\n');
    await expectRejected('export const load = () => import("pg");\n');
  });

  it("eslint rejects a database client import through a relative node_modules path", async () => {
    await expectRejected(
      'import { Pool } from "../../../node_modules/@neondatabase/serverless/index.mjs";\nexport { Pool };\n',
    );
  });

  it("eslint rejects a database client import silenced by an eslint-disable comment", async () => {
    for (const code of [
      'import pg from "pg"; // eslint-disable-line no-restricted-imports\nexport { pg };\n',
      '// eslint-disable-next-line no-restricted-imports\nimport pg from "pg";\nexport { pg };\n',
      '/* eslint-disable */\nimport pg from "pg";\nexport { pg };\n',
      '/* eslint no-restricted-imports: "off" */\nimport pg from "pg";\nexport { pg };\n',
    ])
      await expectRejected(code);
  });

  it("eslint rejects a database client import in a file outside src/ (lib/db.ts)", async () => {
    // src/ can then import "../../lib/db" and reach Postgres without src/server/.
    await expectRejected('import { Pool } from "@neondatabase/serverless";\nexport { Pool };\n', "lib/db.ts");
  });

  it("eslint rejects require(), import = require() and export * of the database client outside src/server/ (holds)", async () => {
    for (const code of [
      'export const pg = require("pg");\n',
      'import pg = require("pg");\nexport { pg };\n',
      'export * from "drizzle-orm";\n',
      'export { neon } from "@neondatabase/serverless";\n',
      'import x from "@neondatabase/serverless/index.mjs";\nexport { x };\n',
    ])
      await expectRejected(code);
    for (const filePath of ["src/features/x/a.mts", "src/features/x/a.cjs", "src/features/x/a.tsx"])
      await expectRejected('import pg from "pg";\nexport { pg };\n', filePath);
  });
});
