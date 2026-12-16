import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    environment: "node",
    // Fork: CI runs on ubuntu-24.04, slower than upstream's 8-vCPU runners; the megabyte approval-text test takes over 5 s there.
    testTimeout: 20_000,
    include: ["src/**/*.test.ts", "stories/**/*.story.ts", "benchmarks/**/*.test.ts"],
    setupFiles: [
      "../shared/src/testing/i18n.ts",
      "../shared/src/testing/longTempDir.ts",
      "../shared/src/testing/providerEnv.ts",
      "../shared/src/testing/gitEnv.ts",
    ],
  },
});
