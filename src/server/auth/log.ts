import "server-only";

// Five digits and capitals, with at least one digit: Node's own codes, such as
// EPIPE, have none.
const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/;

// The first SQLSTATE in the values or in their causes.
function sqlstate(values: unknown[]) {
  for (let value of values) {
    for (let depth = 0; depth < 5 && value instanceof Object; depth++) {
      const { code, cause } = value as { code?: unknown; cause?: unknown };
      if (typeof code === "string" && SQLSTATE.test(code)) {
        return code;
      }
      value = cause;
    }
  }
}

// All that sign-in logs about a failure: a fixed text, the level and, if there is
// one, the SQLSTATE. Never a message or a value. Drizzle's message holds the
// query's values, and Postgres can repeat one in its own, so either could show a
// session token or an email (docs/specs/1.4.md, "Errors").
export function logFailure(level: string, values: unknown[]) {
  const code = sqlstate(values);
  const line = `sign-in: ${level}${code ? `, SQLSTATE ${code}` : ""}`;
  if (level === "error") {
    console.error(line);
  } else {
    console.warn(line);
  }
}
