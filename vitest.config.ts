import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"],
  },
});
