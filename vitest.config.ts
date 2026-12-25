import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
    // The default worker pools fail to bootstrap on Windows + Node 26 in this
    // environment ("Cannot read properties of undefined (reading 'config')");
    // vmThreads runs the pure unit tests reliably.
    pool: "vmThreads",
  },
});
