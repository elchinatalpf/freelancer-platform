// Environment validation. Runs when this module is first imported, and
// next.config.ts imports it, so a missing or malformed variable stops
// `next dev`, `next build` and `next start` with a readable message instead
// of failing on first use. Add every new variable here and in .env.example.
// No message may show a value: some are secrets.
import { z } from "zod";

// Without a path, a query, a login or a trailing slash: a URL is its own origin.
const origin = z.url({ abort: true }).refine((value) => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && url.origin === value;
}, "must be an http or https origin, such as https://example.com, without a path or a trailing slash");

const schema = z
  .object({
    APP_URL: origin,
    // Sign-in (docs/specs/1.4.md): the login app_auth, and the key that signs
    // the session cookie. Both or neither; with neither, sign-in is off.
    AUTH_DATABASE_URL: z
      .url({
        protocol: /^postgres(ql)?$/,
        error: "must be a postgres:// or postgresql:// URL",
      })
      .optional(),
    BETTER_AUTH_SECRET: z
      .string()
      .min(32, "must be 32 characters or more")
      .optional(),
    // The fake OAuth server of local runs and CI, where anyone can be any user.
    TEST_OAUTH_URL: origin.optional(),
  })
  .superRefine((env, context) => {
    const problem = (name: string, message: string) =>
      context.addIssue({ code: "custom", path: [name], message });
    const hasDatabase = env.AUTH_DATABASE_URL !== undefined;
    const hasSecret = env.BETTER_AUTH_SECRET !== undefined;

    if (hasDatabase !== hasSecret) {
      problem(
        hasDatabase ? "BETTER_AUTH_SECRET" : "AUTH_DATABASE_URL",
        "is missing: set AUTH_DATABASE_URL and BETTER_AUTH_SECRET both, or neither",
      );
    }
    if (env.TEST_OAUTH_URL === undefined) {
      return;
    }
    const local = [env.TEST_OAUTH_URL, env.APP_URL].every(
      (value) => new URL(value).hostname === "localhost",
    );
    if (!local) {
      problem(
        "TEST_OAUTH_URL",
        "is allowed only when it and APP_URL both have the host localhost",
      );
    }
    if (!hasDatabase || !hasSecret) {
      problem(
        "TEST_OAUTH_URL",
        "is allowed only with AUTH_DATABASE_URL and BETTER_AUTH_SECRET",
      );
    }
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const problems = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
    .join("\n");
  throw new Error(
    `Invalid environment variables (see .env.example):\n${problems}`,
  );
}

export const env = parsed.data;
