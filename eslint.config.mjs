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

// import("pg") and import("pg/x") are not import declarations, so the rule above
// does not see them. The names repeat DATABASE_CLIENT_IMPORTS, and esquery ends
// a regex at the first "/", so each slash is written \x2f. "i" because APFS
// resolves PG.
const DYNAMIC_DATABASE_CLIENT_IMPORT =
  "ImportExpression[source.type='Literal'][source.value=/^(@neondatabase\\x2fserverless|drizzle-orm|pg|postgres)(\\x2f|$)/i]";

// The same two disguises as the static patterns below: a path through
// node_modules, and a percent-encoded name (node%5Fmodules), which Node decodes.
const DYNAMIC_DISGUISED_IMPORT =
  "ImportExpression[source.type='Literal'][source.value=/node_modules\\x2f|%/i]";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    ignores: ["src/server/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              // The leading slash anchors each name to the start of the import
              // path, so a local file such as ./pg is not restricted.
              group: DATABASE_CLIENT_IMPORTS.map((name) => `/${name}`),
              message:
                "Only src/server/ may import the database client (ADR 1).",
            },
            {
              // A path through node_modules reaches the client under another
              // name. Separate object: a pattern takes group or regex, not both.
              regex: "node_modules/",
              message:
                "Only src/server/ may import the database client (ADR 1).",
            },
            {
              // Node percent-decodes a relative specifier, so node%5Fmodules
              // gets past the pattern above.
              regex: "%",
              message:
                "Only src/server/ may import the database client (ADR 1).",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: DYNAMIC_DATABASE_CLIENT_IMPORT,
          message: "Only src/server/ may import the database client (ADR 1).",
        },
        {
          selector: DYNAMIC_DISGUISED_IMPORT,
          message: "Only src/server/ may import the database client (ADR 1).",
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
