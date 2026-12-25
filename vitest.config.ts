import { defineConfig } from "vitest/config";
import unit, { shared, sharedTest } from "./vitest.unit.config";

// The database of compose.yaml (docs/specs/1.2.md, Part B). The password is a
// local throwaway: that database listens on 127.0.0.1 only and holds test data.
const LOCAL_DATABASE_URL =
  "postgresql://postgres:local-only-password@127.0.0.1:54329/postgres";

export default defineConfig({
  ...shared,
  test: {
    projects: [
      unit,
      {
        ...shared,
        test: {
          ...sharedTest,
          name: "integration",
          env: {
            ...sharedTest.env,
            DATABASE_URL: process.env.DATABASE_URL ?? LOCAL_DATABASE_URL,
          },
          include: ["tests/integration/**", "tests/security/**"],
        },
      },
    ],
  },
});
