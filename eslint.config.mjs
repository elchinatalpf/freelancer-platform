import { builtinModules, isBuiltin } from "node:module";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// ADR 1: only the Data Access Layer in src/server/ may import these.
const DATABASE_CLIENT_IMPORTS = [
  "@neondatabase/serverless",
  "drizzle-orm",
  "drizzle-orm/*",
  "pg",
  "postgres",
];

const ADR_1_MESSAGE =
  "Only src/server/ may import the database client (ADR 1).";

// import("pg") and import("pg/x") are not import declarations, so the patterns
// below do not see them. The names repeat DATABASE_CLIENT_IMPORTS, and esquery
// ends a regex at the first "/", so each slash is written \x2f. Flags "iu", as
// no-restricted-imports uses for a regex: APFS resolves PG, and ſ (U+017F) as s.
const DYNAMIC_DATABASE_CLIENT_IMPORT =
  "ImportExpression[source.type='Literal'][source.value=/^(@neondatabase\\x2fserverless|drizzle-orm|pg|postgres)(\\x2f|$)/iu]";

// The import paths the repo may write: nothing else is a literal specifier.
// Case-sensitive, ASCII only. No "?", "#", "%", "!", backslash, whitespace or
// scheme other than node: (Node and the bundlers rewrite or drop those before
// resolving the name). SEGMENT is one path segment; NAME_SEGMENT may not be "."
// or "..", so a package subpath cannot climb out (next/../pg).
const SEGMENT = "[A-Za-z0-9._-]+";
const NAME_SEGMENT = "(?!\\.+(?:/|$))[A-Za-z0-9._-]+";
const PACKAGE_NAME = "[a-z0-9][a-z0-9._-]*";
// The built-in modules of the Node that runs ESLint (pinned to 26 locally and in
// CI). builtinModules also lists the ones Node exposes only with the prefix
// (node:test, node:sqlite, node:sea); isBuiltin keeps only real built-ins. Not
// [a-z0-9_/]+ after "node:": a loader may strip the prefix and load a package.
const NODE_BUILTINS = [
  ...new Set(builtinModules.map((name) => name.replace(/^node:/, ""))),
]
  .filter((name) => isBuiltin(`node:${name}`))
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

const ALLOWED_SHAPES = [
  // node:fs, node:fs/promises, node:test
  `node:(?:${NODE_BUILTINS.join("|")})`,
  // ./a, ../a/b.js
  `\\.{1,2}(?:/${SEGMENT})+`,
  // @/env (tsconfig paths: @/* is ./src/*)
  `@/${NAME_SEGMENT}(?:/${NAME_SEGMENT})*`,
  // next/server, @vitest/x, eslint-config-next/core-web-vitals
  `(?:@${PACKAGE_NAME}/)?${PACKAGE_NAME}(?:/${NAME_SEGMENT})*`,
];

// Each source is used twice, as a no-restricted-imports regex pattern (import
// declarations and export ... from) and as an ImportExpression selector
// (import("...")). The client names are not here: the allowlist lets "pg" through
// as a package name, and the client rules above reject it.
const SPECIFIER_RULES = [
  // A path through node_modules reaches the client under another name.
  { source: "node_modules/", caseSensitive: false, message: ADR_1_MESSAGE },
  // A negative lookahead: it matches, and so rejects, what no shape allows.
  // Case-sensitive: under "i", ſ would count as s.
  {
    source: `^(?!(?:${ALLOWED_SHAPES.join("|")})$)`,
    caseSensitive: true,
    message:
      "Import paths must be plain ASCII package names, relative paths, @/ or node: (ADR 1 boundary).",
  },
];

// What an import declaration may not name: these clients, and what SPECIFIER_RULES
// rejects.
const restrictedImports = (clients) => [
  {
    // The leading slash anchors each name to the start of the import path, so a
    // local file such as ./pg is not restricted.
    group: clients.map((name) => `/${name}`),
    message: ADR_1_MESSAGE,
  },
  // Separate objects: a pattern takes group or regex, not both.
  ...SPECIFIER_RULES.map(({ source, caseSensitive, message }) => ({
    regex: source,
    caseSensitive,
    message,
  })),
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    ignores: ["src/server/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: restrictedImports(DATABASE_CLIENT_IMPORTS) },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: DYNAMIC_DATABASE_CLIENT_IMPORT,
          message: ADR_1_MESSAGE,
        },
        ...SPECIFIER_RULES.map(({ source, caseSensitive, message }) => ({
          selector: `ImportExpression[source.type='Literal'][source.value=/${source.replaceAll("/", "\\x2f")}/${caseSensitive ? "u" : "iu"}]`,
          message,
        })),
      ],
    },
  },
  {
    // The setup that the integration and e2e tests share makes the test database.
    // Playwright cannot load src/server/db/pool.ts, so these files may import "pg"
    // itself (docs/specs/1.4.md): that exact name, in an import declaration only.
    files: ["tests/setup/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: restrictedImports(
            DATABASE_CLIENT_IMPORTS.map((name) =>
              name === "pg" ? "pg/*" : name,
            ),
          ),
        },
      ],
    },
  },
  // No comment may switch the boundary off. Applies to every file.
  { linterOptions: { noInlineConfig: true } },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Tool output, at the root only:
    ".vitest/**",
    ".stryker-tmp/**",
    "reports/**",
    "test-results/**",
    "playwright-report/**",
  ]),
]);

export default eslintConfig;
