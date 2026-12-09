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

// Classes of specifier that can name the client without its name. Each source is
// used twice, as a no-restricted-imports regex pattern (import declarations and
// export ... from) and as an ImportExpression selector (import("...")).
const SPECIFIER_CLASSES = [
  // A path through node_modules reaches the client under another name.
  { source: "node_modules/", message: ADR_1_MESSAGE },
  // Node percent-decodes a relative specifier: node%5Fmodules.
  { source: "%", message: "Percent-encoded import paths are not allowed." },
  // The file system folds some characters to ASCII: node_moduleſ, postgreſ.
  // Case-sensitive: under "i", ſ counts as s, so [^\x00-\x7F] would not match it.
  {
    source: "[^\\x00-\\x7F]",
    caseSensitive: true,
    message: "Non-ASCII import paths are not allowed.",
  },
  // data:, file:, https: and the like load code from outside the name list.
  {
    source: "^(?!node:)[a-z][a-z0-9+.-]*:",
    message: "Only node: URL imports are allowed.",
  },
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
        {
          patterns: [
            {
              // The leading slash anchors each name to the start of the import
              // path, so a local file such as ./pg is not restricted.
              group: DATABASE_CLIENT_IMPORTS.map((name) => `/${name}`),
              message: ADR_1_MESSAGE,
            },
            // Separate objects: a pattern takes group or regex, not both.
            ...SPECIFIER_CLASSES.map(({ source, caseSensitive, message }) => ({
              regex: source,
              caseSensitive,
              message,
            })),
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: DYNAMIC_DATABASE_CLIENT_IMPORT,
          message: ADR_1_MESSAGE,
        },
        ...SPECIFIER_CLASSES.map(({ source, caseSensitive, message }) => ({
          selector: `ImportExpression[source.type='Literal'][source.value=/${source.replaceAll("/", "\\x2f")}/${caseSensitive ? "u" : "iu"}]`,
          message,
        })),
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
