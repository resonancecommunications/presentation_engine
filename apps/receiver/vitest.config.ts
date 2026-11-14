import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    // Closing Chrome / Electron in afterAll can take longer than the 10 s default under load.
    hookTimeout: 60_000,
    globalSetup: ["tests/globalSetup.ts"],
  },
});
