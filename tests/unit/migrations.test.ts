// Drizzle runs only the migrations that are newer than the last one applied, and
// skips an older one without an error: acceptance test 38 of docs/specs/1.3.md.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DRIZZLE = new URL("../../drizzle/", import.meta.url);

const { entries } = JSON.parse(
  readFileSync(new URL("meta/_journal.json", DRIZZLE), "utf8"),
) as { entries: { when: number; tag: string }[] };

describe("the migrations", () => {
  it("38: `when` rises from entry to entry", () => {
    const times = entries.map((entry) => entry.when);

    expect(times.length).toBeGreaterThan(0);
    for (let i = 1; i < times.length; i++) {
      expect(times[i], entries[i].tag).toBeGreaterThan(times[i - 1]);
    }
  });

  it("38: the journal's entries and the .sql files match one to one", () => {
    const files = readdirSync(DRIZZLE).filter((file) => file.endsWith(".sql"));
    const listed = entries.map((entry) => `${entry.tag}.sql`);

    expect(listed.sort()).toEqual(files.sort());
  });
});
